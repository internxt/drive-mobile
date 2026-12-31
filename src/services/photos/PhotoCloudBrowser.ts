import fileSystemService from '@internxt-mobile/services/FileSystemService';
import { DriveFileData } from '@internxt-mobile/types/drive/file';
import { FetchPaginatedFolder } from '@internxt-mobile/types/drive/folder';
import { Thumbnail } from '@internxt/sdk/dist/drive/storage/types';
import { logger } from 'src/services/common';
import {
  DELTA_PAGE_LIMIT,
  driveFolderService,
  FOLDER_DELTA_MAX_FOLDER_UUIDS,
} from 'src/services/drive/folder/driveFolder.service';
import { buildBurstBaseSet, linkBurst } from './burst/BurstCloudLinker';
import { isBurstMemberPlainName } from './burst/burst.constants';
import { PhotosDatabaseClosedError } from './errors';
import {
  AssetSyncEntry,
  AssetSyncStatus,
  BurstRole,
  CloudAssetEntry,
  LivePhotoRole,
  PhotoDayFolderEntry,
  PhotoMonthFolderRef,
  PhotoMonthSyncEntry,
  photosLocalDB,
} from './database/photosLocalDB';
import cloudAssetTable from './database/tables/cloud_asset';
import {
  getPairedVideoPlainNameFromPhoto,
  getPhotoPlainNameFromPairedVideo,
  isPairedVideoPlainName,
} from './livePhoto.constants';
import { DeviceListResult, photosDeviceService } from './photosDeviceService';

const HOUR_MS = 60 * 60 * 1000;
const CACHE_TTL_MS = 24 * HOUR_MS;
const PAGE_SIZE = 50;
const DELTA_FULL_LISTING_SINCE = new Date(0).toISOString();
const REMOVED_FROM_DRIVE_STATUSES = new Set<AssetSyncStatus>(['deleted', 'cloud_deleted']);
const MIN_MONTH_NUMBER = 1;
const MAX_MONTH_NUMBER = 12;
const MS_PER_SECOND = 1000;

const truncateToSecond = (timestampMs: number): number => Math.floor(timestampMs / MS_PER_SECOND) * MS_PER_SECOND;

// The SDK's Thumbnail type omits `createdAt`, need to add it
type ThumbnailWithCreatedAt = Thumbnail & { createdAt?: string };

/**
 * Picks the most recently created thumbnail. A file can have several thumbnail entries (e.g.
 * after an edited photo is re-uploaded and a new thumbnail is generated), and `id` is an
 * autoincrement fallback for when `createdAt` isn't present on either candidate.
 */
const pickLatestThumbnail = (thumbnails: ThumbnailWithCreatedAt[] | undefined): ThumbnailWithCreatedAt | null => {
  if (!thumbnails?.length) {
    return null;
  }
  return thumbnails.reduce((newest, candidate) => {
    if (candidate.createdAt && newest.createdAt) {
      return new Date(candidate.createdAt).getTime() > new Date(newest.createdAt).getTime() ? candidate : newest;
    }
    return candidate.id > newest.id ? candidate : newest;
  }, thumbnails[0]);
};

const resolveBurstFields = (
  baseName: string | null,
  fileUuid: string,
  plainNameIndex: Map<string, string>,
  burstBaseSet: Set<string>,
): { burstRole?: BurstRole; burstGroupId?: string } => {
  const burstLink = linkBurst(baseName, fileUuid, plainNameIndex, burstBaseSet);
  if (!burstLink && baseName && isBurstMemberPlainName(baseName)) {
    logger.warn(
      `[CloudBrowser] .burst member ${baseName} has no representative in the same day-folder — cross-day burst detected`,
    );
  }
  return burstLink ? { burstRole: burstLink.burstRole, burstGroupId: burstLink.burstGroupId } : {};
};

const fetchAllPages = async <T>(fetcher: (offset: number) => Promise<T[]>): Promise<T[]> => {
  const alltItems: T[] = [];
  let offset = 0;
  let batch: T[];
  do {
    batch = await fetcher(offset);
    alltItems.push(...batch);
    offset += PAGE_SIZE;
  } while (batch.length === PAGE_SIZE);
  return alltItems;
};

/** Asked window is widened by this much because the endpoint's `updatedAt` filter is strict `>`. */
const DELTA_OVERLAP_MS = 60 * 1000;
const RECENT_MONTHS_ALWAYS_CHECKED = 12;

/** How long since the delta last asked about a non-recent month before it asks again. */
const OLDER_MONTH_DELTA_TTL_MS = 30 * 60 * 1000;

/**
 * How long since the delta last asked about a month before the full sync has to read it instead. Well
 * inside the ~180 days a tombstone survives before hard delete, so a deletion can never slip past
 * both paths.
 */
const DELTA_COVERAGE_MAX_AGE_DAYS = 7;
const DELTA_COVERAGE_MAX_AGE_MS = DELTA_COVERAGE_MAX_AGE_DAYS * 24 * HOUR_MS;
const MAX_LOGGED_FILES = 10;
const UNCONFIRMED_DISCOVERED_AT = 0;
/** Month where the cloud index files the assets whose creation time is unknown (`folderDate` 0). */
const UNDATED_ASSETS_MONTH = '1970:1';

/** What a delta pass applied to one month. */
export interface DeltaMonthReport {
  entries: CloudAssetEntry[];
  deletedIds: string[];
  /** Remote ids that were marked deleted from the cloud and are back in this delta. */
  restoredIds: string[];
  addedDayFolders: number;
  removedDayFolders: number;
  returnedFileCount: number;
  /** How many deleted files arrived under each status, lowercased. */
  deletedByStatus: Record<string, number>;
  /** Deleted files, named, so a deletion made elsewhere can be recognised in the log. */
  deletedFiles: { remoteFileId: string; fileName: string; status: string }[];
  /** Files that arrived alive with no row in the local index — a new upload or a restore. */
  newOrRestoredFiles: { remoteFileId: string; fileName: string }[];
}

interface MonthStructureRefresh {
  dayFolders: PhotoDayFolderEntry[];
  addedFolders: PhotoDayFolderEntry[];
  removedFolders: PhotoDayFolderEntry[];
}

/** Renders the per-status counts of deleted files as `: 1 trashed, 7 deleted`, or nothing if there are none. */
const formatStatusBreakdown = (deletedByStatus: Record<string, number>): string => {
  const parts = Object.entries(deletedByStatus).map(([status, count]) => `${count} ${status}`);
  return parts.length > 0 ? `: ${parts.join(', ')}` : '';
};

const getNewestUpdatedAt = (files: DriveFileData[]): number | null => {
  const newest = files.reduce(
    (current, file) => Math.max(current, file.updatedAt ? new Date(file.updatedAt).getTime() : 0),
    0,
  );
  return newest > 0 ? newest : null;
};

const isDeletedStatus = (status: string | undefined | null): boolean => {
  const normalized = status?.toLowerCase();
  return normalized === 'trashed' || normalized === 'deleted';
};

const formatMonthLabel = (month: { deviceId: string; year: number; month: number }): string =>
  `device=${month.deviceId} ${month.year}/${String(month.month).padStart(2, '0')}`;

const toDayFolderEntry = (
  folder: FetchPaginatedFolder,
  month: { deviceId: string; year: number; month: number },
): PhotoDayFolderEntry => {
  const parsedDay = Number.parseInt(folder.plainName ?? '', 10);
  return {
    dayFolderUuid: folder.uuid,
    deviceId: month.deviceId,
    year: month.year,
    month: month.month,
    day: Number.isNaN(parsedDay) ? 1 : parsedDay,
  };
};

const groupByFolderUuid = (files: DriveFileData[]): Map<string, DriveFileData[]> => {
  const grouped = new Map<string, DriveFileData[]>();
  for (const file of files) {
    const folderUuid = file.folderUuid;
    if (!folderUuid) continue;
    const group = grouped.get(folderUuid);
    if (group) group.push(file);
    else grouped.set(folderUuid, [file]);
  }
  return grouped;
};

/** Warns when a file's `creationTime` falls on a different day than the folder holding it. */
const warnOnCreationTimeDayMismatch = (files: DriveFileData[], dayFolder: PhotoDayFolderEntry, label: string): void => {
  for (const file of files) {
    if (!file.creationTime) continue;
    const creationDate = new Date(file.creationTime);
    if (creationDate.getDate() !== dayFolder.day || creationDate.getMonth() + 1 !== dayFolder.month) {
      logger.warn(
        `[CloudDelta] ${label} — ${file.uuid} sits in day folder ${dayFolder.day} but its creation time says ` +
          `${creationDate.getMonth() + 1}/${creationDate.getDate()} — trusting the folder`,
      );
    }
  }
};

/**
 * Summarises what a delta pass is about to apply to one month.
 *
 * @param params.structure - Day folders added or removed since the last cycle.
 * @param params.entries - Entries the delta will upsert.
 * @param params.files - Every file the delta returned, whatever its status.
 * @param params.deleted - The subset of files reported as trashed or deleted.
 * @param params.knownAssets - Rows already stored for the same day folders, used to tell a file
 * that is new or restored from one the index already had.
 */
const buildMonthReport = (params: {
  structure: MonthStructureRefresh;
  entries: CloudAssetEntry[];
  files: DriveFileData[];
  deleted: DriveFileData[];
  knownAssets: CloudAssetEntry[];
}): DeltaMonthReport => {
  const { structure, entries, files, deleted, knownAssets } = params;
  const knownRemoteIds = new Set(knownAssets.map((asset) => asset.remoteFileId));

  const newOrRestoredFiles = entries
    .filter((entry) => !knownRemoteIds.has(entry.remoteFileId))
    .map((entry) => ({ remoteFileId: entry.remoteFileId, fileName: entry.fileName }));

  const deletedByStatus = deleted.reduce<Record<string, number>>((counts, file) => {
    const status = file.status?.toLowerCase() ?? 'unknown';
    counts[status] = (counts[status] ?? 0) + 1;
    return counts;
  }, {});

  return {
    entries,
    deletedIds: deleted.map((file) => file.uuid),
    restoredIds: [],
    deletedFiles: deleted.map((file) => ({
      remoteFileId: file.uuid,
      fileName: file.plainName,
      status: file.status?.toLowerCase() ?? 'unknown',
    })),
    newOrRestoredFiles,
    addedDayFolders: structure.addedFolders.length,
    removedDayFolders: structure.removedFolders.length,
    returnedFileCount: files.length,
    deletedByStatus,
  };
};

const KEYS_KEPT_WHEN_INCOMING_IS_EMPTY = new Set<keyof CloudAssetEntry>(
  cloudAssetTable.KEYS_KEPT_WHEN_INCOMING_IS_EMPTY,
);

const hasSameStoredContent = (entry: CloudAssetEntry, storedAsset: CloudAssetEntry): boolean => {
  const comparedKeys = (Object.keys(entry) as (keyof CloudAssetEntry)[]).filter(
    (key) => key !== 'discoveredAt' && key !== 'thumbnailPath',
  );
  return comparedKeys.every((key) => {
    const incomingValue = entry[key] ?? null;
    if (incomingValue === null && KEYS_KEPT_WHEN_INCOMING_IS_EMPTY.has(key)) {
      return true;
    }
    return incomingValue === (storedAsset[key] ?? null);
  });
};

/** Drops the entries identical to their stored row, keeping every one whose stored row is still provisional. */
const selectEntriesToWrite = (entries: CloudAssetEntry[], knownAssets: CloudAssetEntry[]): CloudAssetEntry[] => {
  const knownAssetById = new Map(knownAssets.map((asset) => [asset.remoteFileId, asset]));
  return entries.filter((entry) => {
    const storedAsset = knownAssetById.get(entry.remoteFileId);
    return (
      !storedAsset ||
      storedAsset.discoveredAt === UNCONFIRMED_DISCOVERED_AT ||
      !hasSameStoredContent(entry, storedAsset)
    );
  });
};

const monthKey = (year: number, month: number): string => `${year}-${month}`;

const deviceMonthKey = (deviceId: string, year: number, month: number): string =>
  `${deviceId}:${monthKey(year, month)}`;

/**
 * Orders months the way the user notices them: their own device before the others, most recent
 * month first. The timeline opens at the top, so this is the order in which changes surface — both
 * paths sort by it so neither leaves the month the user is looking at until last.
 */
const byOwnDeviceThenNewest =
  (currentDeviceId: string | undefined) =>
  (a: PhotoMonthFolderRef, b: PhotoMonthFolderRef): number => {
    const ownership = Number(a.deviceId !== currentDeviceId) - Number(b.deviceId !== currentDeviceId);
    if (ownership !== 0) return ownership;
    if (a.year !== b.year) return b.year - a.year;
    return b.month - a.month;
  };

/** Keys of the last `RECENT_MONTHS_ALWAYS_CHECKED` calendar months, most recent first. */
const buildRecentMonthKeys = (now: Date): Set<string> => {
  const keys = new Set<string>();
  for (let offset = 0; offset < RECENT_MONTHS_ALWAYS_CHECKED; offset++) {
    const target = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    keys.add(monthKey(target.getFullYear(), target.getMonth() + 1));
  }
  return keys;
};

/**
 * Picks the months worth asking the delta for. The recent window is asked on every cycle, because
 * that is where edits and deletions land. Older months carry their own TTL so the whole tree stays
 * covered without paying for it every time.
 *
 * The TTL is measured against `lastDeltaCheckAt`, never `lastServerUpdatedAt`: the latter is a
 * Drive timestamp, so an old month would always look overdue and the TTL would throttle nothing.
 */
const selectMonthsToCheck = (
  months: PhotoMonthSyncEntry[],
  now: Date,
  skipMonthsCheckedSince?: number,
): PhotoMonthSyncEntry[] => {
  const recentKeys = buildRecentMonthKeys(now);
  return months.filter((month) => {
    if (
      skipMonthsCheckedSince !== undefined &&
      month.lastDeltaCheckAt !== null &&
      month.lastDeltaCheckAt >= skipMonthsCheckedSince
    ) {
      return false;
    }
    if (recentKeys.has(monthKey(month.year, month.month))) return true;
    if (month.lastDeltaCheckAt === null) return true;
    return now.getTime() - month.lastDeltaCheckAt >= OLDER_MONTH_DELTA_TTL_MS;
  });
};

/**
 * Picks the months the full sync still has to read: the ones the delta has never asked about, and
 * the ones it has not reached for long enough that a tombstone could have been hard-deleted behind
 * it.
 *
 * Like the delta's own TTL, this is measured against `lastDeltaCheckAt` and never
 * `lastServerUpdatedAt` — a Drive timestamp would leave every old month permanently overdue and the
 * full sync would never shrink.
 *
 * @param months - Months discovered in Drive this cycle.
 * @param knownByKey - What the local index knows about each of them.
 * @param force - A manual refresh, which fully syncs everything without exception.
 */
const selectMonthsToFullSync = <T extends { deviceId: string; year: number; month: number }>(
  months: T[],
  knownByKey: Map<string, PhotoMonthSyncEntry>,
  force: boolean,
  now: Date,
): T[] => {
  if (force) return months;
  return months.filter((month) => {
    const known = knownByKey.get(deviceMonthKey(month.deviceId, month.year, month.month));
    if (!known?.lastDeltaCheckAt) return true;
    return now.getTime() - known.lastDeltaCheckAt >= DELTA_COVERAGE_MAX_AGE_MS;
  });
};

class PhotoCloudBrowserService {
  private readonly cloudIndexUpdateSubscribers = new Set<() => void>();

  private readonly inFlightMonthBackfills = new Map<string, Promise<number>>();
  private readonly pendingMonthBackfillReruns = new Set<string>();

  constructor(
    private readonly folderService: typeof driveFolderService,
    private readonly localDB: typeof photosLocalDB,
  ) {}

  subscribeToCloudIndexUpdates(callback: () => void): () => void {
    this.cloudIndexUpdateSubscribers.add(callback);
    return () => {
      this.cloudIndexUpdateSubscribers.delete(callback);
    };
  }

  private notifyCloudIndexUpdated(): void {
    this.cloudIndexUpdateSubscribers.forEach((callback) => {
      try {
        callback();
      } catch (error) {
        logger.error('[CloudBrowser] Cloud index update subscriber failed', { error });
      }
    });
  }

  async listDeviceFolders(currentDeviceId: string | undefined): Promise<DeviceListResult> {
    return photosDeviceService.listDevicesWithFallback(currentDeviceId ?? null);
  }

  /**
   * Writes a `cloud_asset` row for a just-synced asset directly, without fetching Drive. Always
   * called after `asset_sync` is marked synced, regardless of which upload/replace path produced
   * it. Maps whatever `asset_sync` already knows (thumbnail, content refs, burst/Live Photo
   * pairing); fields it doesn't have preserve the value already in `cloud_asset`, if any. Queues
   * a background backfill whenever the thumbnail or content refs (`contentFileId`/`bucket`) are
   * still missing, so the row converges without waiting for the month's TTL. No-op if there's no
   * fresh thumbnail data and a complete row already exists for this asset.
   *
   * @param assetId - Local asset id whose `asset_sync` row was just marked synced.
   * @param deviceId - This device's folder uuid, or null if unknown (no-op in that case).
   */
  async recordSyncedAsset(assetId: string, deviceId: string | null): Promise<void> {
    if (!deviceId) {
      logger.info(`[CloudBrowser] recordSyncedAsset skipped — assetId=${assetId}, no deviceId`);
      return;
    }
    const assetEntry = await this.localDB.getStatus(assetId);
    if (!assetEntry?.remoteFileId) {
      logger.info(`[CloudBrowser] recordSyncedAsset skipped — assetId=${assetId}, no remoteFileId in asset_sync`);
      return;
    }

    const existing = await this.localDB.getCloudAssetById(assetEntry.remoteFileId);
    const wasAlreadyInCloudIndex = !!existing;

    if (!assetEntry.thumbnailBucketId && existing?.thumbnailBucketId) {
      this.notifyCloudIndexUpdated();
      logger.info(
        `[CloudBrowser] recordSyncedAsset skipped — remoteFileId=${assetEntry.remoteFileId} already complete in cloud index`,
      );
      return;
    }

    const entry = this.buildCloudAssetEntry(assetEntry, deviceId, existing);
    if (assetEntry.thumbnailBucketId) {
      // Must run before the upsert — it reads the thumbnail_bucket_file still in cloud_asset.
      await this.evictStaleThumbnailCacheFiles([entry]);
    }
    await this.localDB.upsertCloudAsset(entry);
    if (wasAlreadyInCloudIndex) {
      this.notifyCloudIndexUpdated();
    }

    const hasFullContentRefs = !!(assetEntry.contentFileId && assetEntry.bucket);
    if (assetEntry.thumbnailBucketId && hasFullContentRefs) {
      logger.info(
        `[CloudBrowser] Recorded synced asset in cloud index (complete, no fetch) — remoteFileId=${assetEntry.remoteFileId}`,
      );
      return;
    }

    logger.info(
      `[CloudBrowser] Recorded synced asset in cloud index (${assetEntry.thumbnailBucketId ? 'content refs pending' : 'thumbnail pending'}) — remoteFileId=${assetEntry.remoteFileId}`,
    );
    this.queueMonthBackfill(deviceId, assetEntry.creationTime, 'after upload');
  }

  /**
   * Fires a `fetchMonth({force: true})` in the background for the month containing
   * `creationTimeMs`. Coalesces with any backfill already in flight for the same device/month
   * (see `inFlightMonthBackfills`) instead of starting a redundant one.
   *
   * @param deviceId - Device folder uuid whose month should be re-fetched.
   * @param creationTimeMs - Creation time (ms) of the asset that triggered this backfill; used
   *   only to resolve which year/month to fetch. No-op if null.
   * @param context - Short label included in log lines to distinguish callers (e.g. "after upload").
   */
  queueMonthBackfill(deviceId: string, creationTimeMs: number | null, context: string): void {
    const monthBackfillKey = this.getMonthBackfillKey(deviceId, creationTimeMs);
    if (!monthBackfillKey) {
      return;
    }
    const { key, year, month } = monthBackfillKey;

    if (this.inFlightMonthBackfills.has(key)) {
      this.pendingMonthBackfillReruns.add(key);
      logger.info(
        `[CloudBrowser] Backfill ${context} — device=${deviceId} ${year}/${month} already in flight, scheduled a re-run after it`,
      );
      return;
    }

    const backfill = this.fetchMonth({
      deviceId,
      deviceFolderUuid: deviceId,
      year,
      month,
      force: true,
      currentDeviceId: deviceId,
    })
      .then((count) => {
        logger.info(
          `[CloudBrowser] Backfill ${context} — device=${deviceId} ${year}/${month}, ${count} file(s) upserted`,
        );
        if (count > 0) {
          this.notifyCloudIndexUpdated();
        }
        return count;
      })
      .catch((err: unknown) => {
        if (err instanceof PhotosDatabaseClosedError) {
          this.pendingMonthBackfillReruns.delete(key);
          logger.info(`[CloudBrowser] Backfill ${context} stopped for ${deviceId} ${year}/${month}: database closed`);
          return 0;
        }
        logger.warn(`[CloudBrowser] Backfill ${context} failed for ${deviceId} ${year}/${month}: ${err}`);
        return 0;
      })
      .finally(() => {
        this.inFlightMonthBackfills.delete(key);
        if (this.pendingMonthBackfillReruns.delete(key)) {
          this.queueMonthBackfill(deviceId, creationTimeMs, context);
        }
      });

    this.inFlightMonthBackfills.set(key, backfill);
  }

  /**
   * Schedules one more read of the month containing `creationTimeMs` after the backfill already running
   * for it. Does nothing when no backfill of that month is running.
   */
  rerunMonthBackfillIfInFlight(deviceId: string, creationTimeMs: number | null, context: string): void {
    const monthBackfillKey = this.getMonthBackfillKey(deviceId, creationTimeMs);
    if (!monthBackfillKey) {
      return;
    }
    const { key, year, month } = monthBackfillKey;

    if (this.inFlightMonthBackfills.has(key)) {
      this.pendingMonthBackfillReruns.add(key);
      logger.info(
        `[CloudBrowser] Backfill ${context} — device=${deviceId} ${year}/${month} already in flight, scheduled a re-run after it`,
      );
    }
  }

  private getMonthBackfillKey(
    deviceId: string,
    creationTimeMs: number | null,
  ): { key: string; year: number; month: number } | null {
    if (!creationTimeMs) {
      return null;
    }
    const date = new Date(creationTimeMs);
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    return { key: `${deviceId}:${year}:${month}`, year, month };
  }

  /**
   * Builds a `cloud_asset` row from an `asset_sync` entry, mapping over whatever this call
   * already knows (thumbnail/content refs, burst/Live Photo pairing) and leaving the rest null.
   * Safe to write partially — `upsertCloudAsset`'s COALESCE semantics preserve any field a
   * previous real fetch already populated instead of overwriting it with null.
   *
   * @param entry - The `asset_sync` row to build from.
   * @param deviceId - This device's folder uuid.
   * @param existing - The current `cloud_asset` row for this remoteFileId, if any — used to carry
   *   over fields this call can't determine (currently `isFavorite`).
   * @returns The corresponding `cloud_asset` row, ready to upsert.
   */
  private buildCloudAssetEntry(
    entry: AssetSyncEntry,
    deviceId: string,
    existing?: CloudAssetEntry | null,
  ): CloudAssetEntry {
    const folderDate = entry.creationTime
      ? (() => {
          const d = new Date(entry.creationTime as number);
          return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        })()
      : 0;
    return {
      remoteFileId: entry.remoteFileId as string,
      deviceId,
      folderDate,
      fileName: entry.fileName ?? entry.assetId,
      fileSize: entry.fileSize,
      fileId: entry.contentFileId,
      bucket: entry.bucket,
      folderUuid: entry.folderUuid,
      thumbnailPath: null,
      thumbnailBucketId: entry.thumbnailBucketId,
      thumbnailBucketFile: entry.thumbnailBucketFile,
      thumbnailType: entry.thumbnailType,
      // Local capture time, used as a proxy until a real fetch overwrites it with Drive's own value.
      creationTimeApi: entry.creationTime,
      ...this.buildLivePhotoAndBurstFields(entry),
      discoveredAt: 0,
      uploadedAt: entry.syncedAt ?? Date.now(),
      isFavorite: existing?.isFavorite ?? false,
    };
  }

  /**
   * Derives the Live Photo/burst pairing fields shared by both direct-write `cloud_asset`
   * builders. `entry.isLivePhoto`/`entry.isBurst` and their pairing ids are known from
   * `asset_sync` regardless of whether the thumbnail/content refs are present.
   *
   * @param entry - The `asset_sync` row to derive pairing from.
   * @returns `isLivePhoto`, `livePhotoRole`, `pairedRemoteFileId`, `burstRole`, `burstGroupId`.
   */
  private buildLivePhotoAndBurstFields(
    entry: AssetSyncEntry,
  ): Pick<CloudAssetEntry, 'isLivePhoto' | 'livePhotoRole' | 'pairedRemoteFileId' | 'burstRole' | 'burstGroupId'> {
    return {
      isLivePhoto: entry.isLivePhoto,
      livePhotoRole: entry.isLivePhoto ? 'photo' : undefined,
      pairedRemoteFileId: entry.isLivePhoto ? entry.pairedVideoRemoteFileId : undefined,
      burstRole: entry.isBurst ? 'representative' : undefined,
      // entry.remoteFileId, not entry.burstId (a different, local id) — see BurstCloudLinker.linkBurst.
      burstGroupId: entry.isBurst ? (entry.remoteFileId ?? undefined) : undefined,
    };
  }

  /**
   * @returns Ids of the entries whose cloud row could not be written.
   */
  private async preserveCloudVisibilityForOrphans(
    deletedAssetSyncEntries: AssetSyncEntry[],
    deviceId: string,
  ): Promise<Set<string>> {
    const monthsToBackfill = new Map<string, number>();
    const failedAssetIds = new Set<string>();
    for (const deletedAssetSyncEntry of deletedAssetSyncEntries) {
      if (!deletedAssetSyncEntry.remoteFileId) {
        logger.info(
          `[CloudBrowser] deleteAssetSyncPreservingCloudVisibility — assetId=${deletedAssetSyncEntry.assetId} skipped, never had a remote backup`,
        );
        continue;
      }
      try {
        const existingCloudAsset = await this.localDB.getCloudAssetById(deletedAssetSyncEntry.remoteFileId);
        logger.info(
          `[CloudBrowser] deleteAssetSyncPreservingCloudVisibility — assetId=${deletedAssetSyncEntry.assetId}, remoteFileId=${deletedAssetSyncEntry.remoteFileId}, hasExistingCloudRow=${!!existingCloudAsset}`,
        );
        const isRemovedFromDrive = REMOVED_FROM_DRIVE_STATUSES.has(deletedAssetSyncEntry.status);
        if (!existingCloudAsset && !isRemovedFromDrive) {
          await this.localDB.upsertCloudAsset(this.buildCloudAssetEntry(deletedAssetSyncEntry, deviceId));
          logger.info(
            `[CloudBrowser] Synthesized cloud entry before local delete — remoteFileId=${deletedAssetSyncEntry.remoteFileId}, fileName=${deletedAssetSyncEntry.fileName ?? 'unknown'}`,
          );
        }
      } catch (error) {
        if (error instanceof PhotosDatabaseClosedError) {
          throw error;
        }
        logger.warn(
          `[CloudBrowser] Could not preserve cloud visibility for assetId=${deletedAssetSyncEntry.assetId}, keeping its asset_sync row: ${error}`,
        );
        failedAssetIds.add(deletedAssetSyncEntry.assetId);
        continue;
      }
      if (deletedAssetSyncEntry.creationTime) {
        const creationDate = new Date(deletedAssetSyncEntry.creationTime);
        monthsToBackfill.set(
          `${creationDate.getFullYear()}:${creationDate.getMonth() + 1}`,
          deletedAssetSyncEntry.creationTime,
        );
      }
    }
    for (const creationTimeMs of monthsToBackfill.values()) {
      this.queueMonthBackfill(deviceId, creationTimeMs, 'after local delete');
    }
    return failedAssetIds;
  }

  /**
   * Removes `asset_sync` rows for locally-deleted assets that had a remote backup but no
   * `cloud_asset` row yet (upload happened inside the cloud-sync TTL window, or on a build
   * predating this fix) — without this, the asset would vanish from the timeline entirely
   * instead of surfacing as cloud-only. Inserts a minimal `cloud_asset` row synchronously
   * (from data already in `asset_sync`, so it works offline) and kicks off a best-effort
   * background refresh of the asset's day-folder to fill in real thumbnails/pairing.
   *
   * @param assetIds - Ids of the local assets to remove from `asset_sync`.
   * @param deviceId - This device's folder uuid, or null if unknown (nothing is removed).
   * @returns The number of `asset_sync` rows removed. Rows whose cloud row could not be written are
   *   kept, so the next pass retries them.
   */
  async deleteAssetSyncPreservingCloudVisibility(assetIds: string[], deviceId: string | null): Promise<number> {
    if (assetIds.length === 0) {
      return 0;
    }
    if (!deviceId) {
      logger.info(
        `[CloudBrowser] deleteAssetSyncPreservingCloudVisibility — kept ${assetIds.length} row(s), no deviceId yet`,
      );
      return 0;
    }
    const deletedAssetSyncEntries = (
      await Promise.all(assetIds.map((assetId) => this.localDB.getStatus(assetId)))
    ).filter((assetSyncEntry): assetSyncEntry is AssetSyncEntry => assetSyncEntry !== null);
    const failedAssetIds = await this.preserveCloudVisibilityForOrphans(deletedAssetSyncEntries, deviceId);
    const removableAssetIds = assetIds.filter((assetId) => !failedAssetIds.has(assetId));
    await this.localDB.deleteAssetSyncBulk(removableAssetIds);
    return removableAssetIds.length;
  }

  /**
   * Removes `asset_sync` rows for assets no longer present on the device, preserving cloud
   * visibility for any that had a remote backup (see `deleteAssetSyncPreservingCloudVisibility`).
   *
   * @param localAssetIds - Ids of the assets currently on the device.
   * @param deviceId - This device's folder uuid, or null if unknown.
   * @returns The number of `asset_sync` rows removed.
   */
  async cleanupOrphanedAssetSync(localAssetIds: Set<string>, deviceId: string | null): Promise<number> {
    const orphanAssetsIds = await this.localDB.getOrphanedAssetSyncIds(localAssetIds);
    if (orphanAssetsIds.length === 0) {
      return 0;
    }
    return this.deleteAssetSyncPreservingCloudVisibility(orphanAssetsIds, deviceId);
  }

  async fetchMonth(params: {
    deviceId: string;
    deviceFolderUuid: string;
    year: number;
    month: number;
    onMonthFetched?: () => void;
    force?: boolean;
    currentDeviceId?: string;
  }): Promise<number> {
    const { deviceId, deviceFolderUuid, year, month, onMonthFetched, force, currentDeviceId } = params;
    if (!force) {
      const lastFullSyncAt = await this.localDB.getMonthLastFullSyncAt(deviceId, year, month);
      if (lastFullSyncAt !== null && Date.now() - lastFullSyncAt < CACHE_TTL_MS) {
        return 0;
      }
    }

    const yearFolder = await this.findChildFolder(deviceFolderUuid, String(year));
    if (!yearFolder) {
      return 0;
    }

    const monthStr = String(month).padStart(2, '0');
    const monthFolder = await this.findChildFolder(yearFolder.uuid, monthStr);
    if (!monthFolder) {
      return 0;
    }

    return this.fetchMonthFromFolder({
      deviceId,
      monthFolderUuid: monthFolder.uuid,
      year,
      month,
      onMonthFetched,
      force,
      currentDeviceId,
      cycleStartedAt: truncateToSecond(Date.now()),
    });
  }

  async syncAllHistory(options: {
    onMonthFetched?: () => void;
    isCancelled?: () => boolean;
    force?: boolean;
    currentDeviceId: string | undefined;
  }): Promise<void> {
    const { onMonthFetched, isCancelled, force, currentDeviceId } = options;
    if (isCancelled?.()) {
      return;
    }
    logger.info(
      `[CloudBrowser] syncAllHistory — currentDeviceId=${currentDeviceId ?? 'none'}, force=${force ?? false}`,
    );
    const cycleStartedAt = truncateToSecond(Date.now());
    const { devices, isFromNetwork } = await this.listDeviceFolders(currentDeviceId);
    if (!isFromNetwork) {
      logger.info('[CloudBrowser] Device list came from the cache — skipping device and month deletions this cycle');
    }
    if (devices.length === 0) {
      logger.info('[CloudBrowser] No device folders found — skipping sync');
      if (currentDeviceId && isFromNetwork) {
        // Own device folder gone from cloud — every remote reference is stale. Reset synced
        // assets to pending (not cloud_deleted) so the next upload cycle restores the backup.
        await this.purgeDeletedDevices(devices, onMonthFetched);
        await this.localDB.resetSyncedToPending(cycleStartedAt);
      }
      return;
    }

    const currentDeviceMissing =
      isFromNetwork && !!currentDeviceId && !devices.some((device) => device.uuid === currentDeviceId);
    if (currentDeviceMissing) {
      logger.info(
        `[CloudBrowser] Current device "${currentDeviceId}" not found among Drive's device folders — resetting synced assets to pending`,
      );
      await this.localDB.resetSyncedToPending(cycleStartedAt);
    }
    logger.info(`[CloudBrowser] Syncing ${devices.length} device(s): ${devices.map((d) => d.uuid).join(', ')}`);

    if (isFromNetwork) {
      await this.purgeDeletedDevices(devices, onMonthFetched);
    }

    const months = await this.discoverAvailableMonths(devices);

    // Workers pull from the front of this array, so the user's own recent months are refreshed
    // without waiting behind other devices.
    months.sort(byOwnDeviceThenNewest(currentDeviceId));

    const knownMonths = await this.listKnownMonths(devices);
    const knownByKey = new Map(
      knownMonths.map((entry): [string, PhotoMonthSyncEntry] => [
        deviceMonthKey(entry.deviceId, entry.year, entry.month),
        entry,
      ]),
    );
    const monthsToFullSync = selectMonthsToFullSync(months, knownByKey, force ?? false, new Date());

    const isDatabaseOpen = await this.fullSyncMonths({
      monthsCount: months.length,
      devicesCount: devices.length,
      monthsToFullSync,
      onMonthFetched,
      isCancelled,
      force,
      currentDeviceId,
      cycleStartedAt,
    });
    if (!isDatabaseOpen) {
      return;
    }

    if (isCancelled?.()) {
      logger.info('[CloudBrowser] Sync cancelled — skipping deleted-months reconciliation');
      return;
    }

    if (!isFromNetwork) {
      return;
    }

    await this.reconcileDeletedMonths({ devices, discoveredMonths: months, currentDeviceId, cycleStartedAt });
  }

  /**
   * Fully syncs the given months with a small pool of workers and logs the months left stale.
   * Returns false when the database was closed during the sync, true otherwise.
   */
  private async fullSyncMonths(params: {
    monthsCount: number;
    devicesCount: number;
    monthsToFullSync: { deviceId: string; monthFolderUuid: string; year: number; month: number }[];
    onMonthFetched?: () => void;
    isCancelled?: () => boolean;
    force?: boolean;
    currentDeviceId: string | undefined;
    cycleStartedAt: number;
  }): Promise<boolean> {
    const {
      monthsCount,
      devicesCount,
      monthsToFullSync,
      onMonthFetched,
      isCancelled,
      force,
      currentDeviceId,
      cycleStartedAt,
    } = params;
    if (monthsCount === 0) {
      logger.info('[CloudBrowser] Discovery found no months in cloud');
      return true;
    }
    logger.info(
      `[CloudBrowser] Discovered ${monthsCount} months across ${devicesCount} device(s)` +
        `${force ? ' — TTL bypassed (force refresh)' : ''} — full-syncing ${monthsToFullSync.length}, ` +
        `${monthsCount - monthsToFullSync.length} left to the delta`,
    );
    const CONCURRENCY = 3;
    let cursor = 0;
    let isDatabaseClosed = false;
    const staleMonths: string[] = [];
    const worker = async (): Promise<void> => {
      while (cursor < monthsToFullSync.length) {
        if (isCancelled?.()) {
          return;
        }
        const target = monthsToFullSync[cursor++];
        try {
          await this.fetchMonthFromFolder({
            deviceId: target.deviceId,
            monthFolderUuid: target.monthFolderUuid,
            year: target.year,
            month: target.month,
            onMonthFetched,
            force,
            currentDeviceId,
            cycleStartedAt,
          });
        } catch (error) {
          if (error instanceof PhotosDatabaseClosedError) {
            isDatabaseClosed = true;
            cursor = monthsToFullSync.length;
            return;
          }
          staleMonths.push(formatMonthLabel(target));
          logger.error(`[CloudBrowser] ${formatMonthLabel(target)} — could not be refreshed`, { error });
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

    if (isDatabaseClosed) {
      logger.info('[CloudBrowser] Full sync stopped: database closed');
      return false;
    }

    if (staleMonths.length > 0) {
      logger.warn(`[CloudBrowser] ${staleMonths.length} month(s) left stale this cycle: ${staleMonths.join(', ')}`);
    }
    return true;
  }

  /**
   * Delta path — looks for changes in each due month without listing its files, using the folder
   * delta endpoint, and applies them to the local index. Months from every device are checked in one
   * pass ordered by `byOwnDeviceThenNewest`, so what the user is looking at is refreshed first.
   *
   * @param options.currentDeviceId - This device's own folder uuid, or undefined if unknown.
   * @param options.isCancelled - Polled before listing devices and between months to abort early.
   * @param options.onMonthFetched - Called once per month that changed anything.
   * @param options.skipMonthsCheckedSince - Months whose last delta check is at or after this time are skipped.
   */
  async syncDeltaChanges(options: {
    currentDeviceId: string | undefined;
    isCancelled?: () => boolean;
    onMonthFetched?: () => void;
    skipMonthsCheckedSince?: number;
  }): Promise<void> {
    if (options.isCancelled?.()) {
      return;
    }
    const { devices } = await this.listDeviceFolders(options.currentDeviceId);
    const knownMonths = await this.listKnownMonths(devices);
    const monthsToCheck = selectMonthsToCheck(knownMonths, new Date(), options.skipMonthsCheckedSince).sort(
      byOwnDeviceThenNewest(options.currentDeviceId),
    );
    const skippedMonthsCount =
      options.skipMonthsCheckedSince === undefined
        ? 0
        : selectMonthsToCheck(knownMonths, new Date()).length - monthsToCheck.length;
    if (skippedMonthsCount > 0) {
      logger.info(`[CloudDelta] Skipped ${skippedMonthsCount} month(s) already checked in this pass`);
    }

    if (monthsToCheck.length === 0) {
      logger.info('[CloudDelta] No month is due a check');
      return;
    }

    for (const month of monthsToCheck) {
      if (options.isCancelled?.()) return;
      try {
        const report = await this.syncMonthChanges(month, month.deviceId === options.currentDeviceId);
        if (report && (report.entries.length > 0 || report.deletedIds.length > 0 || report.restoredIds.length > 0)) {
          options.onMonthFetched?.();
        }
      } catch (error) {
        if (error instanceof PhotosDatabaseClosedError) {
          logger.info('[CloudDelta] Delta stopped: database closed');
          return;
        }
        logger.error(`[CloudDelta] ${formatMonthLabel(month)} — delta failed`, { error });
      }
    }
  }

  /**
   * Checks one month for changes and applies them: refreshes its day folders, asks the delta
   * endpoint for the files that moved, and stores the result.
   *
   * @param month - Month to check, with the folder uuid and the point its last delta reached.
   * @param isCurrentDevice - Whether the month belongs to this device.
   * @returns The pass's report, or null if the month folder is gone or holds no day folders.
   */
  async syncMonthChanges(month: PhotoMonthSyncEntry, isCurrentDevice = false): Promise<DeltaMonthReport | null> {
    const label = formatMonthLabel(month);

    const structure = await this.refreshMonthStructure(month);
    if (!structure) {
      logger.info(`[CloudDelta] ${label} — month folder is gone, leaving it to the full sync`);
      return null;
    }

    await this.removeVanishedDayFolders(structure.removedFolders);

    const dayFolderUuids = structure.dayFolders.map((folder) => folder.dayFolderUuid);
    if (dayFolderUuids.length === 0) {
      logger.info(`[CloudDelta] ${label} — month has no day folders`);
      return null;
    }

    const addedFolderUuids = new Set(structure.addedFolders.map((folder) => folder.dayFolderUuid));
    const files = await this.fetchDeltaFiles({
      knownDayFolderUuids: dayFolderUuids.filter((uuid) => !addedFolderUuids.has(uuid)),
      addedDayFolderUuids: dayFolderUuids.filter((uuid) => addedFolderUuids.has(uuid)),
      lastServerUpdatedAt: month.lastServerUpdatedAt,
    });
    const deleted = files.filter((file) => isDeletedStatus(file.status));
    const alive = files.filter((file) => !isDeletedStatus(file.status));

    const knownAssets = await this.localDB.getCloudAssetsByFolderUuids(dayFolderUuids);
    const deletedIds = new Set(deleted.map((file) => file.uuid));
    const builtEntries = this.buildDeltaEntries({ alive, knownAssets, deletedIds, structure, label });
    const entries = selectEntriesToWrite(builtEntries, knownAssets);

    const report = buildMonthReport({ structure, entries, files, deleted, knownAssets });

    report.restoredIds = await this.applyDeltaChanges({
      month,
      entries,
      receivedEntries: builtEntries,
      deleted,
      files,
      isCurrentDevice,
    });
    await this.localDB.upsertDayFolders(structure.addedFolders);
    this.logDeltaCycle(label, report, alive.length, deleted.length);
    return report;
  }

  /**
   * Lists the month's day folders in Drive and diffs them against the ones already known, so a day
   * created or removed since the last cycle is picked up before the file delta is asked for.
   *
   * @param month - Month being checked, carrying the folder uuid to list.
   * @returns The month's day folders plus what changed, or null if the month folder is gone.
   */
  private async refreshMonthStructure(month: PhotoMonthSyncEntry): Promise<MonthStructureRefresh | null> {
    const knownFolders = await this.localDB.getDayFoldersByMonth(month.deviceId, month.year, month.month);

    let cloudFolders: FetchPaginatedFolder[];
    try {
      cloudFolders = await this.listAllFolders(month.monthFolderUuid);
    } catch (error) {
      logger.warn(`[CloudDelta] ${formatMonthLabel(month)} — could not list day folders`, { error });
      return null;
    }

    const dayFolders = cloudFolders.map((folder) => toDayFolderEntry(folder, month));
    const knownUuids = new Set(knownFolders.map((folder) => folder.dayFolderUuid));
    const cloudUuids = new Set(dayFolders.map((folder) => folder.dayFolderUuid));

    const addedFolders = dayFolders.filter((folder) => !knownUuids.has(folder.dayFolderUuid));
    const removedFolders = knownFolders.filter((folder) => !cloudUuids.has(folder.dayFolderUuid));

    return { dayFolders, addedFolders, removedFolders };
  }

  /**
   * Marks the confirmed photos of day folders that no longer exist in Drive as deleted, then drops
   * the folder records. Provisional rows (`discoveredAt` 0) are left for the upload that created them.
   */
  private async removeVanishedDayFolders(removedFolders: PhotoDayFolderEntry[]): Promise<void> {
    if (removedFolders.length === 0) {
      return;
    }

    const removedFolderUuids = removedFolders.map((folder) => folder.dayFolderUuid);
    const storedAssets = await this.localDB.getCloudAssetsByFolderUuids(removedFolderUuids);
    const confirmedIds = new Set(
      storedAssets
        .filter((asset) => asset.discoveredAt !== UNCONFIRMED_DISCOVERED_AT)
        .map((asset) => asset.remoteFileId),
    );

    const removedCount = await this.markMissingAsCloudDeleted({ knownIds: confirmedIds, foundIds: new Set() });
    await this.localDB.deleteDayFolders(removedFolderUuids);

    if (removedCount > 0) {
      this.notifyCloudIndexUpdated();
    }
  }

  /**
   * Follows the delta endpoint's cursor pagination for every batch of day folders it accepts at once.
   * Known folders are asked from just before the last sync; added ones from the beginning.
   */
  private async fetchDeltaFiles(params: {
    knownDayFolderUuids: string[];
    addedDayFolderUuids: string[];
    lastServerUpdatedAt: number | null;
  }): Promise<DriveFileData[]> {
    const { knownDayFolderUuids, addedDayFolderUuids, lastServerUpdatedAt } = params;
    const since = Math.max(0, (lastServerUpdatedAt ?? 0) - DELTA_OVERLAP_MS);

    const knownFiles = await this.fetchDeltaFilesSince(knownDayFolderUuids, new Date(since).toISOString());
    const addedFiles = await this.fetchDeltaFilesSince(addedDayFolderUuids, DELTA_FULL_LISTING_SINCE);
    return [...knownFiles, ...addedFiles];
  }

  private async fetchDeltaFilesSince(dayFolderUuids: string[], updatedAt: string): Promise<DriveFileData[]> {
    const files: DriveFileData[] = [];

    for (let i = 0; i < dayFolderUuids.length; i += FOLDER_DELTA_MAX_FOLDER_UUIDS) {
      const folderUuids = dayFolderUuids.slice(i, i + FOLDER_DELTA_MAX_FOLDER_UUIDS);
      let cursor: string | undefined;
      do {
        const page = await this.folderService.getFolderDeltaChanges({
          folderUuids,
          updatedAt,
          cursor,
          limit: DELTA_PAGE_LIMIT,
        });
        files.push(...page.files);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
    }

    return files;
  }

  /**
   * Builds the cloud asset entries the delta would write, pairing Live Photos and bursts within
   * each day folder, against the union of what the local index already holds for it and what just arrived.
   *
   * @param params.alive - Files from the delta that are not trashed or deleted.
   * @param params.knownAssets - Assets already stored for the same day folders.
   * @param params.deletedIds - Remote file ids the delta reports as trashed or deleted, which must
   * not pair with anything nor count as a burst base.
   * @param params.structure - The month's day folders, used to date each file by its folder.
   * @param params.label - Month label used for logging.
   */
  private buildDeltaEntries(params: {
    alive: DriveFileData[];
    knownAssets: CloudAssetEntry[];
    deletedIds: Set<string>;
    structure: MonthStructureRefresh;
    label: string;
  }): CloudAssetEntry[] {
    const { alive, knownAssets, deletedIds, structure, label } = params;

    const survivingAssets = knownAssets.filter((asset) => !deletedIds.has(asset.remoteFileId));
    const survivingAssetsByFolderUuid = new Map<string, CloudAssetEntry[]>();
    for (const asset of survivingAssets) {
      const folderUuid = asset.folderUuid ?? '';
      const assetsInFolder = survivingAssetsByFolderUuid.get(folderUuid);
      if (assetsInFolder) {
        assetsInFolder.push(asset);
      } else {
        survivingAssetsByFolderUuid.set(folderUuid, [asset]);
      }
    }

    const dayFolderByUuid = new Map(structure.dayFolders.map((folder) => [folder.dayFolderUuid, folder]));
    const now = Date.now();
    const entries: CloudAssetEntry[] = [];

    for (const [folderUuid, filesInFolder] of groupByFolderUuid(alive)) {
      const dayFolder = dayFolderByUuid.get(folderUuid);
      if (!dayFolder) {
        logger.warn(`[CloudDelta] ${label} — ${filesInFolder.length} file(s) in unknown day folder ${folderUuid}`);
        continue;
      }
      const folderDate = new Date(dayFolder.year, dayFolder.month - 1, dayFolder.day).getTime();
      warnOnCreationTimeDayMismatch(filesInFolder, dayFolder, label);

      const storedAssetsInFolder = survivingAssetsByFolderUuid.get(folderUuid) ?? [];
      const plainNameIndex = new Map<string, string>();
      for (const asset of storedAssetsInFolder) {
        if (asset.plainName) {
          plainNameIndex.set(asset.plainName.toLowerCase(), asset.remoteFileId);
        }
      }
      for (const [plainName, uuid] of this.buildPlainNameIndex(filesInFolder)) {
        plainNameIndex.set(plainName, uuid);
      }
      const burstBaseSet = buildBurstBaseSet([
        ...storedAssetsInFolder.map((asset) => asset.plainName),
        ...filesInFolder.map((file) => file.plainName),
      ]);

      entries.push(
        ...this.buildCloudAssetEntries({
          files: filesInFolder,
          plainNameIndex,
          burstBaseSet,
          deviceId: dayFolder.deviceId,
          folderDate,
          now,
        }),
      );
    }

    return entries;
  }

  /**
   * Applies a month's delta to the local index. Deletes the cached thumbnails that changed, upserts
   * `entries`, links each photo to the paired video found in `receivedEntries`, removes the files
   * that arrived deleted, restores this device's photos that came back after being marked deleted,
   * and stores the check time and the month's newest server update time.
   *
   * @param params.month - Month the changes belong to.
   * @param params.entries - Entries to write: new, changed, or still provisional in the local index.
   * @param params.receivedEntries - Every entry built from the files the delta returned as not
   * deleted, of any type, including the ones identical to their stored row.
   * @param params.deleted - Files the delta reported as trashed or deleted.
   * @param params.files - Every file the delta returned, used for the month's newest server update time.
   * @param params.isCurrentDevice - Whether the month belongs to this device. Only then are photos
   * that came back restored.
   * @returns Remote ids of the photos restored.
   */
  private async applyDeltaChanges(params: {
    month: PhotoMonthSyncEntry;
    entries: CloudAssetEntry[];
    receivedEntries: CloudAssetEntry[];
    deleted: DriveFileData[];
    files: DriveFileData[];
    isCurrentDevice: boolean;
  }): Promise<string[]> {
    const { month, entries, receivedEntries, deleted, files, isCurrentDevice } = params;
    const { deviceId, year, month: monthNumber } = month;

    await this.evictStaleThumbnailCacheFiles(entries);
    await this.localDB.upsertCloudAssets(entries);
    await this.localDB.linkPhotosToPairedVideos(receivedEntries);

    for (const file of deleted) {
      await this.localDB.markCloudDeleted(file.uuid);
      await this.localDB.deleteCloudAsset(file.uuid);
    }

    let restoredIds: string[] = [];
    if (isCurrentDevice && receivedEntries.length > 0) {
      const cloudDeletedIds = await this.localDB.getCloudDeletedRemoteIdsByCreationMonth(year, monthNumber);
      const reappeared = receivedEntries.map((entry) => entry.remoteFileId).filter((id) => cloudDeletedIds.has(id));
      if (reappeared.length > 0) {
        await this.localDB.revertCloudDeleted(reappeared);
        restoredIds = reappeared;
        logger.info(`[CloudDelta] ${formatMonthLabel(month)} — ${reappeared.length} photo(s) back from deleted`);
      }
    }

    await this.localDB.setMonthLastDeltaCheckAt(deviceId, year, monthNumber, Date.now());

    const newestUpdatedAt = files.reduce(
      (newest, file) => Math.max(newest, file.updatedAt ? new Date(file.updatedAt).getTime() : 0),
      month.lastServerUpdatedAt ?? 0,
    );
    if (newestUpdatedAt > 0) {
      await this.localDB.setMonthLastServerUpdatedAt(deviceId, year, monthNumber, newestUpdatedAt);
    }

    return restoredIds;
  }

  /** Logs what the delta did for one month, plus the first few discrepancies behind its counters. */
  private logDeltaCycle(label: string, report: DeltaMonthReport, aliveCount: number, deletedCount: number): void {
    logger.info(
      `[CloudDelta] ${label} — days +${report.addedDayFolders}/-${report.removedDayFolders} | ` +
        `${report.returnedFileCount} file(s): ${aliveCount} alive, ` +
        `${deletedCount} deleted${formatStatusBreakdown(report.deletedByStatus)} | ` +
        `${report.newOrRestoredFiles.length} new or restored`,
    );

    if (report.deletedFiles.length > 0) {
      logger.info(
        `[CloudDelta] ${label} — deleted: ${report.deletedFiles
          .slice(0, MAX_LOGGED_FILES)
          .map((file) => `${file.fileName} (${file.remoteFileId}, ${file.status})`)
          .join(', ')}`,
      );
    }
    if (report.newOrRestoredFiles.length > 0) {
      logger.info(
        `[CloudDelta] ${label} — new or restored: ${report.newOrRestoredFiles
          .slice(0, MAX_LOGGED_FILES)
          .map((file) => `${file.fileName} (${file.remoteFileId})`)
          .join(', ')}`,
      );
    }
  }

  private async fetchMonthFromFolder(params: {
    deviceId: string;
    monthFolderUuid: string;
    year: number;
    month: number;
    onMonthFetched?: () => void;
    force?: boolean;
    currentDeviceId: string | undefined;
    cycleStartedAt: number;
  }): Promise<number> {
    const { deviceId, monthFolderUuid, year, month, onMonthFetched, force, currentDeviceId, cycleStartedAt } = params;
    if (!force) {
      const lastFullSyncAt = await this.localDB.getMonthLastFullSyncAt(deviceId, year, month);
      if (lastFullSyncAt !== null && Date.now() - lastFullSyncAt < CACHE_TTL_MS) return 0;
    }

    const dayFolders = await this.listAllFolders(monthFolderUuid);
    const monthFiles = await this.fetchDeltaFilesSince(
      dayFolders.map((dayFolder) => dayFolder.uuid),
      DELTA_FULL_LISTING_SINCE,
    );
    const filesByDayFolderUuid = groupByFolderUuid(monthFiles);
    const dayFolderUuids = new Set(dayFolders.map((dayFolder) => dayFolder.uuid));
    const unmatchedFilesCount = monthFiles.filter(
      (file) => !isDeletedStatus(file.status) && !dayFolderUuids.has(file.folderUuid),
    ).length;
    const now = Date.now();
    let count = 0;
    const foundIds = new Set<string>();
    const dayFolderEntries: PhotoDayFolderEntry[] = [];
    const monthEntries: CloudAssetEntry[] = [];

    for (const dayFolder of dayFolders) {
      const day = Number.parseInt(dayFolder.plainName, 10);
      const resolvedDay = Number.isNaN(day) ? 1 : day;
      const folderDate = new Date(year, month - 1, resolvedDay).getTime();
      dayFolderEntries.push({
        dayFolderUuid: dayFolder.uuid,
        deviceId,
        year,
        month,
        day: resolvedDay,
      });

      const files = filesByDayFolderUuid.get(dayFolder.uuid) ?? [];
      const existingFiles = files.filter((f) => !f.status || f.status.toLowerCase() === 'exists');

      const plainNameIndex = this.buildPlainNameIndex(existingFiles);
      const burstBaseSet = buildBurstBaseSet(existingFiles.map((f) => f.plainName));
      const entries = this.buildCloudAssetEntries({
        files: existingFiles,
        plainNameIndex,
        burstBaseSet,
        deviceId,
        folderDate,
        now,
      });

      await this.evictStaleThumbnailCacheFiles(entries);

      for (const entry of entries) {
        foundIds.add(entry.remoteFileId);
        count++;
        monthEntries.push(entry);
      }
    }

    await this.localDB.upsertCloudAssets(monthEntries);
    await this.localDB.upsertDayFolders(dayFolderEntries);

    if (unmatchedFilesCount > 0) {
      logger.warn(
        `[CloudBrowser] Device "${deviceId}" ${year}/${String(month).padStart(2, '0')} — ${unmatchedFilesCount} file(s) outside the month's day folders, skipping cleanup and month completion`,
      );
    } else {
      await this.reconcileCloudDeletions({ deviceId, year, month, foundIds, currentDeviceId, cycleStartedAt });
      const newestUpdatedAt = getNewestUpdatedAt(monthFiles);
      await this.localDB.markMonthFullySynced({
        deviceId,
        year,
        month,
        monthFolderUuid,
        fullySyncedAt: now,
        lastServerUpdatedAt: newestUpdatedAt === null ? null : Math.min(newestUpdatedAt, cycleStartedAt),
      });
    }

    if (count > 0) {
      logger.info(
        `[CloudBrowser] Device "${deviceId}" ${year}/${String(month).padStart(2, '0')} — ${count} file(s) upserted`,
      );
      onMonthFetched?.();
    } else {
      logger.info(`[CloudBrowser] Device "${deviceId}" ${year}/${String(month).padStart(2, '0')} — empty`);
    }
    return count;
  }

  /**
   * Reconciles what the local DB believes is backed up for this device/month against what was
   * found in Drive. Marks ids no longer found as `cloud_deleted`, and reverts
   * previously `cloud_deleted` ids that are found again back to `synced`.
   *
   * @param params.deviceId - Device folder uuid being reconciled.
   * @param params.year - Year of the month being reconciled.
   * @param params.month - Month being reconciled (1-12).
   * @param params.foundIds - Remote file ids found in Drive for this device/month in this pass.
   * @param params.currentDeviceId - This device's own folder uuid, or undefined if unknown.
   * @param params.cycleStartedAt - Timestamp (ms) captured before this sync cycle started
   * observing the cloud
   */
  private async reconcileCloudDeletions(params: {
    deviceId: string;
    year: number;
    month: number;
    foundIds: Set<string>;
    currentDeviceId: string | undefined;
    cycleStartedAt: number;
  }): Promise<void> {
    const { deviceId, year, month, foundIds, currentDeviceId, cycleStartedAt } = params;
    const monthLabel = `${year}/${String(month).padStart(2, '0')}`;
    logger.info(
      `[CloudBrowser] reconcileCloudDeletions — device=${deviceId} ${monthLabel}, foundIds=${[...foundIds].length}, currentDeviceId=${currentDeviceId ?? 'none'}`,
    );
    const isCurrentDevice = !!currentDeviceId && deviceId === currentDeviceId;

    const knownIds = await this.getKnownRemoteIds({ deviceId, year, month, isCurrentDevice, cycleStartedAt });

    const removedCount = await this.markMissingAsCloudDeleted({ knownIds, foundIds });
    if (removedCount > 0) {
      logger.info(`[CloudBrowser] Device "${deviceId}" ${monthLabel} — ${removedCount} file(s) cloud_deleted`);
    }

    const revertedIds = await this.revertReappearedCloudDeleted({ year, month, foundIds, isCurrentDevice });
    if (revertedIds.length > 0) {
      logger.info(
        `[CloudBrowser] Device "${deviceId}" ${monthLabel} — ${revertedIds.length} file(s) reverted to synced (found in cloud again): ${revertedIds.join(', ')}`,
      );
    }
  }

  /**
   * Returns the remote ids the local DB believes are backed up for this device/month: cached
   * `cloud_asset` entries, plus — when `params.isCurrentDevice` is true — ids already `synced`
   * in `asset_sync` with a matching creation month.
   *
   * @param params.deviceId - Device folder uuid being reconciled.
   * @param params.year - Year of the month being reconciled.
   * @param params.month - Month being reconciled (1-12).
   * @param params.isCurrentDevice - Whether `params.deviceId` is this device's own folder uuid;
   *   when true, `asset_sync` is also consulted.
   * @param params.cycleStartedAt - Timestamp (ms) captured before this sync cycle started
   * observing the cloud
   * @returns The set of known remote file ids.
   */
  private async getKnownRemoteIds(params: {
    deviceId: string;
    year: number;
    month: number;
    isCurrentDevice: boolean;
    cycleStartedAt: number;
  }): Promise<Set<string>> {
    const { deviceId, year, month, isCurrentDevice, cycleStartedAt } = params;
    const knownFromCloud = await this.localDB.getCloudAssetRemoteIdsByDeviceAndMonth(
      deviceId,
      year,
      month,
      cycleStartedAt,
    );
    logger.info(
      `[CloudBrowser] reconcileCloudDeletions — knownFromCloud=${knownFromCloud.size} in local DB for device=${deviceId} ${year}/${String(month).padStart(2, '0')}`,
    );
    const knownIds = new Set(knownFromCloud);

    if (isCurrentDevice) {
      const knownFromSync = await this.localDB.getSyncedRemoteIdsByCreationMonth(year, month, cycleStartedAt);
      for (const id of knownFromSync) {
        knownIds.add(id);
      }
    }
    return knownIds;
  }

  /**
   * Marks ids present in `params.knownIds` but absent from `params.foundIds` as `cloud_deleted`.
   *
   * @param params.knownIds - Remote file ids the local DB believes are backed up.
   * @param params.foundIds - Remote file ids found in Drive for this device/month in this pass.
   * @returns The number of ids marked `cloud_deleted`.
   */
  private async markMissingAsCloudDeleted(params: { knownIds: Set<string>; foundIds: Set<string> }): Promise<number> {
    const { knownIds, foundIds } = params;
    let removedCount = 0;
    for (const knownId of knownIds) {
      if (!foundIds.has(knownId)) {
        await this.localDB.markCloudDeleted(knownId);
        await this.localDB.deleteCloudAsset(knownId);
        removedCount++;
      }
    }
    return removedCount;
  }

  /**
   * Reverts ids already marked `cloud_deleted` back to `synced` if they appear in
   * `params.foundIds` this pass. No-op unless `params.isCurrentDevice` is true — `asset_sync` is
   * only meaningful locally, so other devices have nothing to revert.
   *
   * @param params.year - Year of the month being reconciled.
   * @param params.month - Month being reconciled (1-12).
   * @param params.foundIds - Remote file ids found in Drive for this device/month in this pass.
   * @param params.isCurrentDevice - Whether the device being reconciled is this device's own
   *   folder uuid.
   * @returns The remote file ids that were reverted back to `synced`.
   */
  private async revertReappearedCloudDeleted(params: {
    year: number;
    month: number;
    foundIds: Set<string>;
    isCurrentDevice: boolean;
  }): Promise<string[]> {
    const { year, month, foundIds, isCurrentDevice } = params;
    if (!isCurrentDevice) {
      return [];
    }

    const cloudDeletedIds = await this.localDB.getCloudDeletedRemoteIdsByCreationMonth(year, month);
    const revertedIds = [...cloudDeletedIds].filter((id) => foundIds.has(id));
    if (revertedIds.length > 0) {
      await this.localDB.revertCloudDeleted(revertedIds);
    }
    return revertedIds;
  }

  private async purgeDeletedDevices(activeDevices: { uuid: string }[], onPurged?: () => void): Promise<void> {
    const activeDevicesIds = new Set(activeDevices.map((device) => device.uuid));
    const localIds = await this.localDB.getDistinctCloudAssetDeviceIds();
    const orphanedDeviceIds = localIds.filter((id) => !activeDevicesIds.has(id));
    if (orphanedDeviceIds.length === 0) {
      return;
    }

    logger.info(
      `[CloudBrowser] Purging ${orphanedDeviceIds.length} deleted device(s) from local DB: ${orphanedDeviceIds.join(', ')}`,
    );
    for (const deviceId of orphanedDeviceIds) {
      await this.localDB.deleteDeviceData(deviceId);
      logger.info(`[CloudBrowser] Purged all local data for deleted device=${deviceId}`);
    }
    onPurged?.();
  }

  private async reconcileDeletedMonths(params: {
    devices: { uuid: string }[];
    discoveredMonths: { deviceId: string; year: number; month: number; monthFolderUuid: string }[];
    currentDeviceId: string | undefined;
    cycleStartedAt: number;
  }): Promise<void> {
    const { devices, discoveredMonths, currentDeviceId, cycleStartedAt } = params;
    const discoveredSet = new Set(discoveredMonths.map((m) => `${m.deviceId}:${m.year}:${m.month}`));
    logger.info(
      `[CloudBrowser] reconcileDeletedMonths — ${devices.length} device(s) to reconcile: ${devices.map((d) => d.uuid).join(', ')}`,
    );

    for (const device of devices) {
      const deviceId = device.uuid;
      const cloudMonths = await this.localDB.getCloudAssetMonthsByDevice(deviceId);
      logger.info(
        `[CloudBrowser] reconcileDeletedMonths — device=${deviceId}: ${cloudMonths.length} month(s) in local DB: ${JSON.stringify(cloudMonths)}`,
      );
      const monthSet = new Set(cloudMonths.map((m) => `${m.year}:${m.month}`));

      const knownMonthEntries = await this.localDB.getMonthSyncEntriesByDevice(deviceId);
      for (const entry of knownMonthEntries) {
        if (!discoveredSet.has(`${deviceId}:${entry.year}:${entry.month}`)) {
          await this.localDB.deleteMonthSyncEntry(deviceId, entry.year, entry.month);
        }
      }

      if (currentDeviceId && deviceId === currentDeviceId) {
        const syncedMonths = await this.localDB.getSyncedMonths(cycleStartedAt);
        const isRecreatedDeviceFolder = cloudMonths.length === 0 && syncedMonths.length > 0;
        if (isRecreatedDeviceFolder) {
          logger.info(
            `[CloudBrowser] Device "${deviceId}" has no cloud history but local DB has synced months — resetting to pending for re-upload`,
          );
          await this.localDB.resetSyncedToPending(cycleStartedAt);
          continue;
        }
        for (const m of syncedMonths) monthSet.add(`${m.year}:${m.month}`);
      }

      for (const key of monthSet) {
        if (key === UNDATED_ASSETS_MONTH) {
          continue;
        }
        const [year, month] = key.split(':').map(Number);
        if (!discoveredSet.has(`${deviceId}:${year}:${month}`)) {
          logger.info(
            `[CloudBrowser] Device "${deviceId}" ${year}/${String(month).padStart(2, '0')} — month no longer in cloud`,
          );
          await this.reconcileCloudDeletions({
            deviceId,
            year,
            month,
            foundIds: new Set(),
            currentDeviceId,
            cycleStartedAt,
          });
        }
      }
    }
  }

  private async discoverMonthsForDevice(device: {
    uuid: string;
  }): Promise<{ deviceId: string; year: number; month: number; monthFolderUuid: string }[]> {
    const monthsForDevice: { deviceId: string; year: number; month: number; monthFolderUuid: string }[] = [];
    const yearFolders = await this.listAllFolders(device.uuid);
    for (const yearFolder of yearFolders) {
      const year = Number.parseInt(yearFolder.plainName, 10);
      if (Number.isNaN(year)) continue;
      const monthFolders = await this.listAllFolders(yearFolder.uuid);
      for (const monthFolder of monthFolders) {
        const month = Number.parseInt(monthFolder.plainName, 10);
        if (Number.isNaN(month) || month < MIN_MONTH_NUMBER || month > MAX_MONTH_NUMBER) continue;
        monthsForDevice.push({ deviceId: device.uuid, year, month, monthFolderUuid: monthFolder.uuid });
      }
    }
    return monthsForDevice;
  }

  /** Every month the local index knows across the given devices, in no particular order. */
  private async listKnownMonths(devices: { uuid: string }[]): Promise<PhotoMonthSyncEntry[]> {
    const perDevice = await Promise.all(devices.map((device) => this.localDB.getMonthSyncEntriesByDevice(device.uuid)));
    return perDevice.flat();
  }

  private async discoverAvailableMonths(
    devices: { uuid: string }[],
  ): Promise<{ deviceId: string; year: number; month: number; monthFolderUuid: string }[]> {
    const monthsPerDevice = await Promise.all(devices.map((device) => this.discoverMonthsForDevice(device)));
    const allMonths = monthsPerDevice.flat();
    await this.localDB.upsertMonthSyncEntries(
      allMonths.map(({ deviceId, year, month, monthFolderUuid }) => ({
        deviceId,
        year,
        month,
        monthFolderUuid,
      })),
    );
    return allMonths;
  }

  private buildPlainNameIndex(files: DriveFileData[]): Map<string, string> {
    const index = new Map<string, string>();
    for (const file of files) {
      const baseName = file.plainName;
      index.set(baseName.toLowerCase(), file.uuid);
    }
    return index;
  }

  /**
   * Maps Drive files to cloud asset entries, resolving Live Photo pairs and burst links.
   *
   * @param params.files - Files to map, all belonging to the same day folder.
   * @param params.plainNameIndex - Lowercased plain name to file uuid, covering every candidate a
   * pair or burst link can point at.
   * @param params.burstBaseSet - Base plain names that have at least one `.burst.N` child among
   * those same candidates.
   * @param params.deviceId - Device the day folder belongs to.
   * @param params.folderDate - Timestamp of the day folder.
   * @param params.now - Discovery timestamp written to every entry.
   */
  private buildCloudAssetEntries({
    files,
    plainNameIndex,
    burstBaseSet,
    deviceId,
    folderDate,
    now,
  }: {
    files: DriveFileData[];
    plainNameIndex: Map<string, string>;
    burstBaseSet: Set<string>;
    deviceId: string;
    folderDate: number;
    now: number;
  }): CloudAssetEntry[] {
    const entries: CloudAssetEntry[] = [];

    for (const file of files) {
      const baseName = file.plainName;
      const type = file.type ?? '';
      const fileName = type ? `${baseName}.${type}` : baseName;
      const thumb = pickLatestThumbnail(file.thumbnails);

      let livePhotoRole: LivePhotoRole | null = null;
      let isLivePhoto = false;
      let pairedRemoteFileId: string | null = null;

      if (isPairedVideoPlainName(baseName, type)) {
        const photoPlainName = getPhotoPlainNameFromPairedVideo(baseName).toLowerCase();
        const photoUuid = plainNameIndex.get(photoPlainName);
        if (photoUuid) {
          livePhotoRole = 'paired_video';
          pairedRemoteFileId = photoUuid;
        }
      } else {
        const pairedVideoPlainName = getPairedVideoPlainNameFromPhoto(baseName).toLowerCase();
        const pairedVideoUuid = plainNameIndex.get(pairedVideoPlainName);
        if (pairedVideoUuid) {
          isLivePhoto = true;
          livePhotoRole = 'photo';
          pairedRemoteFileId = pairedVideoUuid;
        }
      }

      entries.push({
        remoteFileId: file.uuid,
        deviceId,
        folderDate,
        fileName,
        fileSize: file.size ? Number(file.size) : null,
        fileId: file.fileId ?? null,
        thumbnailPath: null,
        thumbnailBucketId: thumb?.bucket_id ?? null,
        thumbnailBucketFile: thumb?.bucket_file ?? null,
        thumbnailType: thumb?.type ?? null,
        discoveredAt: now,
        plainName: file.plainName,
        extension: type || null,
        bucket: file.bucket ?? null,
        folderUuid: file.folderUuid ?? null,
        creationTimeApi: file.creationTime ? new Date(file.creationTime).getTime() : null,
        modificationTime: file.modificationTime ? new Date(file.modificationTime).getTime() : null,
        updatedAt: file.updatedAt ? new Date(file.updatedAt).getTime() : null,
        status: file.status ?? null,
        encryptVersion: file.encrypt_version ?? null,
        isLivePhoto,
        livePhotoRole,
        pairedRemoteFileId,
        uploadedAt: new Date(file.createdAt).getTime(),
        isFavorite: file.isFavorite ?? false,
        ...resolveBurstFields(baseName, file.uuid, plainNameIndex, burstBaseSet),
      });
    }

    return entries;
  }

  /**
   * Deletes cached thumbnail files that no longer match the file's current thumbnail bucket file
   * (e.g. after an edited photo replaced its thumbnail on the server). The DB row itself is
   * invalidated by the `upsertCloudAsset` upsert; this only reclaims the orphaned disk file.
   */
  private async evictStaleThumbnailCacheFiles(entries: CloudAssetEntry[]): Promise<void> {
    const entriesWithThumbnail = entries.filter((entry) => entry.thumbnailBucketFile);
    if (entriesWithThumbnail.length === 0) {
      return;
    }

    const cachedRefs = await this.localDB.getCachedThumbnailRefs(
      entriesWithThumbnail.map((entry) => entry.remoteFileId),
    );
    const stalePaths = entriesWithThumbnail
      .map((entry) => {
        const cached = cachedRefs.get(entry.remoteFileId);
        if (
          !cached?.thumbnailPath ||
          !cached.thumbnailBucketFile ||
          cached.thumbnailBucketFile === entry.thumbnailBucketFile
        ) {
          return null;
        }
        return cached.thumbnailPath;
      })
      .filter((path): path is string => path !== null);

    await Promise.all(stalePaths.map((path) => fileSystemService.unlinkIfExists(path)));
  }

  private async findChildFolder(parentUuid: string, name: string): Promise<FetchPaginatedFolder | null> {
    const folders = await fetchAllPages((offset) =>
      this.folderService.getFolderFolders(parentUuid, offset, PAGE_SIZE).then((r) => r.folders),
    );
    return folders.find((f) => f.plainName === name) ?? null;
  }

  private async listAllFolders(parentUuid: string): Promise<FetchPaginatedFolder[]> {
    return fetchAllPages((offset) =>
      this.folderService.getFolderFolders(parentUuid, offset, PAGE_SIZE).then((r) => r.folders),
    );
  }
}

export const photoCloudBrowser = new PhotoCloudBrowserService(driveFolderService, photosLocalDB);
