import * as MediaLibrary from 'expo-media-library/legacy';
import strings from 'assets/lang/strings';
import { shallowEqual } from 'react-redux';
import { isVideoExtension } from 'src/services/drive/file/utils/exifHelpers';
import { CloudAssetEntry } from 'src/services/photos/database/photosLocalDB';
import { isLivePhotoAsset } from 'src/services/photos/livePhoto.constants';
import { resolveAssetCreationTime } from 'src/services/photos/utils/resolveAssetCreationTime';
import { PhotosDisabledReason, PhotoSyncStatus } from 'src/store/slices/photos';
import { GroupSyncStatus } from '../components/GroupHeader/PhotosGroupHeader';
import { TimelineDateGroup } from '../components/PhotosTimeline';
import { CloudPhotoItem, PhotoBackupState, PhotoDateGroup, PhotoItem, TimelinePhotoItem } from '../types';
import { getDateFormatter } from './dateFormatters';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const formatVideoDuration = (seconds: number): string => {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

export const getYesterdayDateString = (now: Date): string => new Date(now.getTime() - MS_PER_DAY).toDateString();

export const getDateLabel = (
  date: Date,
  now: Date,
  todayDateString: string = now.toDateString(),
  yesterdayDateString: string = getYesterdayDateString(now),
  dateString: string = date.toDateString(),
): string => {
  if (dateString === todayDateString) {
    return strings.screens.photos.groupHeader.today;
  }
  if (dateString === yesterdayDateString) {
    return strings.screens.photos.groupHeader.yesterday;
  }

  if (date.getFullYear() === now.getFullYear()) {
    return getDateFormatter('dayMonth').format(date);
  }

  return getDateFormatter('dayMonthYear').format(date);
};

const getBackupState = (
  asset: MediaLibrary.Asset,
  syncedIds: Set<string>,
  cloudDeletedIds?: Set<string>,
): PhotoBackupState => {
  if (syncedIds.has(asset.id)) {
    return 'backed';
  }
  if (cloudDeletedIds?.has(asset.id)) {
    return 'cloud-deleted';
  }
  return 'not-backed';
};

export const assetToPhotoItem = (
  asset: MediaLibrary.Asset,
  syncedIds: Set<string>,
  burstRepresentativeIdSet?: Set<string>,
  incompleteBurstIdSet?: Set<string>,
  cloudDeletedIds?: Set<string>,
): PhotoItem => {
  const isVideo = asset.mediaType === MediaLibrary.MediaType.video;
  return {
    id: asset.id,
    type: 'local',
    uri: asset.uri,
    createdAt: asset.creationTime,
    modificationTime: asset.modificationTime,
    backupState: getBackupState(asset, syncedIds, cloudDeletedIds),
    mediaType: isVideo ? 'video' : 'photo',
    duration: isVideo ? formatVideoDuration(asset.duration) : undefined,
    isLivePhoto: isLivePhotoAsset(asset),
    isBurst: burstRepresentativeIdSet?.has(asset.id) ?? false,
    isBurstUploadIncomplete: incompleteBurstIdSet?.has(asset.id) ?? false,
  };
};

export interface LocalGroupsCache {
  itemsByAsset: WeakMap<MediaLibrary.Asset, PhotoItem>;
  groupsById: Map<string, PhotoDateGroup>;
}

export const createLocalGroupsCache = (): LocalGroupsCache => ({
  itemsByAsset: new WeakMap(),
  groupsById: new Map(),
});

const isSamePhotoList = (first: readonly TimelinePhotoItem[], second: readonly TimelinePhotoItem[]): boolean =>
  first.length === second.length && first.every((photo, index) => photo === second[index]);

/**
 * Groups the assets by day. When `cache` is given, photo items and groups equal to the ones it holds
 * keep their object identity, and `cache` is replaced with the entries of the returned groups.
 */
export const groupAssetsByDate = (
  assets: MediaLibrary.Asset[],
  syncedIds: Set<string>,
  burstRepresentativeIdSet?: Set<string>,
  incompleteBurstIdSet?: Set<string>,
  cloudDeletedIds?: Set<string>,
  cache?: LocalGroupsCache,
): PhotoDateGroup[] => {
  const now = new Date();
  const todayDateString = now.toDateString();
  const yesterdayDateString = getYesterdayDateString(now);
  const groupMap = new Map<string, { label: string; photos: PhotoItem[] }>();
  const nextItemsByAsset = new WeakMap<MediaLibrary.Asset, PhotoItem>();

  for (const asset of assets) {
    const date = new Date(asset.creationTime);
    const groupKey = date.toDateString();

    let group = groupMap.get(groupKey);
    if (!group) {
      group = { label: getDateLabel(date, now, todayDateString, yesterdayDateString, groupKey), photos: [] };
      groupMap.set(groupKey, group);
    }

    const cachedItem = cache?.itemsByAsset.get(asset);
    const isCachedItemCurrent =
      cachedItem?.backupState === getBackupState(asset, syncedIds, cloudDeletedIds) &&
      cachedItem.isBurst === (burstRepresentativeIdSet?.has(asset.id) ?? false) &&
      cachedItem.isBurstUploadIncomplete === (incompleteBurstIdSet?.has(asset.id) ?? false);
    const item = isCachedItemCurrent
      ? cachedItem
      : assetToPhotoItem(asset, syncedIds, burstRepresentativeIdSet, incompleteBurstIdSet, cloudDeletedIds);
    nextItemsByAsset.set(asset, item);
    group.photos.push(item);
  }

  const nextGroupsById = new Map<string, PhotoDateGroup>();
  const groups = Array.from(groupMap.entries()).map(([key, { label, photos }]) => {
    const cachedGroup = cache?.groupsById.get(key);
    const resolvedGroup =
      cachedGroup?.label === label && isSamePhotoList(cachedGroup.photos, photos)
        ? cachedGroup
        : { id: key, label, photos };
    nextGroupsById.set(key, resolvedGroup);
    return resolvedGroup;
  });

  if (cache) {
    cache.itemsByAsset = nextItemsByAsset;
    cache.groupsById = nextGroupsById;
  }

  return groups;
};

export type GroupSyncStatusInputs = Omit<Parameters<typeof getGroupSyncStatus>[0], 'group'>;

export const getGroupSyncStatus = ({
  group,
  syncStatus,
  remainingCount,
  backupProgress,
  isFetchingCloudHistory,
  isPaused,
  disabledReason,
  assetUploadErroredCount,
}: {
  group: PhotoDateGroup;
  syncStatus: PhotoSyncStatus;
  remainingCount: number;
  backupProgress: number | undefined;
  isFetchingCloudHistory: boolean;
  isPaused: boolean;
  disabledReason: PhotosDisabledReason;
  assetUploadErroredCount: number;
}): GroupSyncStatus => {
  if (disabledReason === 'quota-exceeded') {
    return { type: 'paused-storage-full' };
  }

  if (isPaused) {
    return syncStatus === 'pausing' ? { type: 'pausing' } : { type: 'paused', count: remainingCount };
  }

  switch (syncStatus) {
    case 'scanning':
      return { type: 'scanning' };
    case 'uploading':
      return { type: 'uploading', count: remainingCount, backupProgress };
    case 'pausing':
      return { type: 'pausing' };
    case 'synced':
      if (isFetchingCloudHistory) {
        return { type: 'fetching' };
      }
      if (assetUploadErroredCount > 0) {
        return { type: 'upload-error', count: assetUploadErroredCount };
      }
      return { type: 'completed' };
    case 'paused':
      return { type: 'paused', count: remainingCount };
    case 'paused-no-wifi':
      return { type: 'paused-no-wifi' };
    case 'paused-no-connection':
      return { type: 'paused-no-connection' };
    default:
      if (isFetchingCloudHistory) {
        return { type: 'fetching' };
      }
      if (assetUploadErroredCount > 0) {
        return { type: 'upload-error', count: assetUploadErroredCount };
      }
      return { type: 'count', count: group.photos.length };
  }
};

export const cloudEntryToPhotoItem = (entry: CloudAssetEntry): CloudPhotoItem => ({
  id: entry.remoteFileId,
  type: 'cloud-only',
  mediaType: isVideoExtension(entry.fileName.split('.').pop() ?? '') ? 'video' : 'photo',
  thumbnailPath: entry.thumbnailPath,
  thumbnailBucketId: entry.thumbnailBucketId,
  thumbnailBucketFile: entry.thumbnailBucketFile,
  thumbnailType: entry.thumbnailType,
  deviceId: entry.deviceId,
  folderDate: entry.folderDate,
  creationTimeApi: entry.creationTimeApi,
  fileName: entry.fileName,
  isLivePhoto: entry.isLivePhoto,
  pairedVideoRemoteFileId: entry.pairedRemoteFileId ?? undefined,
  isBurst: entry.burstRole === 'representative',
  burstGroupId: entry.burstGroupId ?? undefined,
  uploadedAt: entry.uploadedAt,
  isFavorite: entry.isFavorite ?? false,
});

/**
 * Replaces each item of `nextItems` with the item of `previousItems` that has the same id and equal content.
 * Returns `previousItems` itself when the result matches it item by item.
 */
export const reuseUnchangedCloudItems = (
  previousItems: CloudPhotoItem[],
  nextItems: CloudPhotoItem[],
): CloudPhotoItem[] => {
  const previousItemsById = new Map(previousItems.map((item) => [item.id, item]));
  const reusedItems = nextItems.map((item) => {
    const previousItem = previousItemsById.get(item.id);
    return previousItem !== undefined && shallowEqual(previousItem, item) ? previousItem : item;
  });
  const isSameList =
    reusedItems.length === previousItems.length && reusedItems.every((item, index) => item === previousItems[index]);
  return isSameList ? previousItems : reusedItems;
};

const getTimelineItemTimestamp = (item: TimelinePhotoItem): number =>
  item.type === 'cloud-only'
    ? (resolveAssetCreationTime(item.creationTimeApi, item.folderDate) ?? item.folderDate)
    : item.createdAt;

const sortByRealTimeDesc = (photos: TimelinePhotoItem[]): TimelinePhotoItem[] =>
  photos
    .map((photo) => ({ photo, timestamp: getTimelineItemTimestamp(photo) }))
    .sort((a, b) => {
      const diff = b.timestamp - a.timestamp;
      return diff !== 0 ? diff : a.photo.id.localeCompare(b.photo.id);
    })
    .map(({ photo }) => photo);

export const groupCloudItemsByDay = (cloudItems: CloudPhotoItem[]): Map<string, CloudPhotoItem[]> => {
  const cloudByDay = new Map<string, CloudPhotoItem[]>();
  for (const item of cloudItems) {
    const key = new Date(item.folderDate).toDateString();
    let list = cloudByDay.get(key);
    if (!list) {
      list = [];
      cloudByDay.set(key, list);
    }
    list.push(item);
  }
  return cloudByDay;
};

interface MergedDay {
  localGroup: PhotoDateGroup | undefined;
  cloudItems: CloudPhotoItem[];
  group: PhotoDateGroup;
}

export interface MergedDaysCache {
  days: Map<string, MergedDay>;
}

export const createMergedDaysCache = (): MergedDaysCache => ({ days: new Map() });

/**
 * Merges the cloud items of each day into the local groups. When `cache` is given, a day built from
 * the same local group and the same cloud items, in the same order, as the one it holds keeps its object identity,
 * and `cache.days` is replaced with the days of the returned groups.
 */
export const mergeCloudIntoGroups = (
  localGroups: PhotoDateGroup[],
  cloudByDay: Map<string, CloudPhotoItem[]>,
  cache?: MergedDaysCache,
): PhotoDateGroup[] => {
  if (cloudByDay.size === 0) {
    if (cache) {
      cache.days = new Map();
    }
    return localGroups;
  }

  const now = new Date();
  const todayDateString = now.toDateString();
  const yesterdayDateString = getYesterdayDateString(now);
  const nextDays = new Map<string, MergedDay>();

  const resolveDay = (
    key: string,
    localGroup: PhotoDateGroup | undefined,
    cloudItems: CloudPhotoItem[],
    label: string,
    buildPhotos: () => TimelinePhotoItem[],
  ): PhotoDateGroup => {
    const cachedDay = cache?.days.get(key);
    const group =
      cachedDay &&
      cachedDay.localGroup === localGroup &&
      isSamePhotoList(cachedDay.cloudItems, cloudItems) &&
      cachedDay.group.label === label
        ? cachedDay.group
        : { id: key, label, photos: buildPhotos() };
    nextDays.set(key, { localGroup, cloudItems, group });
    return group;
  };

  const processedKeys = new Set<string>();
  const result: PhotoDateGroup[] = localGroups.map((group) => {
    processedKeys.add(group.id);
    const extra = cloudByDay.get(group.id);
    if (!extra) {
      return group; // no cloud additions — preserve reference so FlashList skips these cells
    }
    return resolveDay(group.id, group, extra, group.label, () => sortByRealTimeDesc([...group.photos, ...extra]));
  });

  for (const [key, photos] of cloudByDay) {
    if (processedKeys.has(key)) {
      continue;
    }
    const label = getDateLabel(new Date(key), now, todayDateString, yesterdayDateString, key);
    result.push(resolveDay(key, undefined, photos, label, () => sortByRealTimeDesc(photos)));
  }

  if (cache) {
    cache.days = nextDays;
  }

  return result
    .map((group) => ({ group, time: new Date(group.id).getTime() }))
    .sort((a, b) => b.time - a.time)
    .map(({ group }) => group);
};

const removeWithheldPhotos = ({
  photos,
  displayedPhotoIds,
  firstVisiblePhotoId,
}: {
  photos: TimelinePhotoItem[];
  displayedPhotoIds: Set<string>;
  firstVisiblePhotoId: string;
}): { keptPhotos: TimelinePhotoItem[]; hasReachedFirstVisiblePhoto: boolean } => {
  const keptPhotos: TimelinePhotoItem[] = [];
  let hasReachedFirstVisiblePhoto = false;

  for (const photo of photos) {
    if (photo.id === firstVisiblePhotoId) {
      hasReachedFirstVisiblePhoto = true;
    }
    if (!hasReachedFirstVisiblePhoto && !displayedPhotoIds.has(photo.id)) {
      continue;
    }
    keptPhotos.push(photo);
  }

  return { keptPhotos, hasReachedFirstVisiblePhoto };
};

/**
 * Removes from `groups` the photos missing from `displayedPhotoIds` that come before
 * `firstVisiblePhotoId`, and drops the groups left empty. Returns `groups` unchanged when nothing is
 * removed or when `firstVisiblePhotoId` is not in `groups`.
 */
export const withholdPhotosInsertedAbove = ({
  groups,
  displayedPhotoIds,
  firstVisiblePhotoId,
}: {
  groups: TimelineDateGroup[];
  displayedPhotoIds: Set<string>;
  firstVisiblePhotoId: string;
}): TimelineDateGroup[] => {
  const keptGroups: TimelineDateGroup[] = [];
  let hasWithheldPhotos = false;
  let isBeforeFirstVisiblePhoto = true;

  for (const timelineGroup of groups) {
    if (!isBeforeFirstVisiblePhoto) {
      keptGroups.push(timelineGroup);
      continue;
    }

    const { keptPhotos, hasReachedFirstVisiblePhoto } = removeWithheldPhotos({
      photos: timelineGroup.group.photos,
      displayedPhotoIds,
      firstVisiblePhotoId,
    });
    isBeforeFirstVisiblePhoto = !hasReachedFirstVisiblePhoto;
    if (keptPhotos.length !== timelineGroup.group.photos.length) {
      hasWithheldPhotos = true;
    }

    if (keptPhotos.length === timelineGroup.group.photos.length) {
      keptGroups.push(timelineGroup);
    } else if (keptPhotos.length > 0) {
      keptGroups.push({ ...timelineGroup, group: { ...timelineGroup.group, photos: keptPhotos } });
    }
  }

  if (!hasWithheldPhotos || isBeforeFirstVisiblePhoto) {
    return groups;
  }
  return keptGroups;
};

export interface WithheldPhotoPositions {
  positionById: Map<string, number>;
  lastWithheldPosition: number;
}

/**
 * Position of every photo of `groups` in timeline order, and the position of the last photo that
 * `withholdPhotosInsertedAbove` holds back with the same arguments, or -1 when none is held back.
 */
export const getWithheldPhotoPositions = ({
  groups,
  displayedPhotoIds,
  firstVisiblePhotoId,
}: {
  groups: TimelineDateGroup[];
  displayedPhotoIds: Set<string>;
  firstVisiblePhotoId: string;
}): WithheldPhotoPositions => {
  const positionById = new Map<string, number>();
  let lastWithheldPosition = -1;
  let isBeforeFirstVisiblePhoto = true;

  for (const timelineGroup of groups) {
    for (const photo of timelineGroup.group.photos) {
      const position = positionById.size;
      positionById.set(photo.id, position);
      if (photo.id === firstVisiblePhotoId) {
        isBeforeFirstVisiblePhoto = false;
      }
      if (isBeforeFirstVisiblePhoto && !displayedPhotoIds.has(photo.id)) {
        lastWithheldPosition = position;
      }
    }
  }

  return { positionById, lastWithheldPosition: isBeforeFirstVisiblePhoto ? -1 : lastWithheldPosition };
};

export interface GroupBoundary {
  startIndex: number;
  id: string;
  label: string;
  group: PhotoDateGroup;
}

export interface FlatTimeline {
  photos: TimelinePhotoItem[];
  boundaries: GroupBoundary[];
}

export const buildFlatTimeline = (groups: TimelineDateGroup[]): FlatTimeline => {
  const photos: TimelinePhotoItem[] = [];
  const boundaries: GroupBoundary[] = [];

  for (const { group } of groups) {
    boundaries.push({ startIndex: photos.length, id: group.id, label: group.label, group });
    for (const photo of group.photos) {
      photos.push(photo);
    }
  }

  return { photos, boundaries };
};

/**
 * Last item at or before the given index, or undefined when the index precedes every item. Runs a
 * binary search.
 *
 * @param entries entries ordered by `startIndex` ascending.
 * @param index item index in the flat timeline.
 */
export const findLastAtOrBefore = <T extends { startIndex: number }>(entries: T[], index: number): T | undefined => {
  let low = 0;
  let high = entries.length - 1;
  let lastMatchingEntry: T | undefined;

  while (low <= high) {
    const middle = (low + high) >> 1;
    if (entries[middle].startIndex <= index) {
      lastMatchingEntry = entries[middle];
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return lastMatchingEntry;
};

export const findGroupForIndex = (boundaries: GroupBoundary[], itemIndex: number): GroupBoundary | undefined =>
  findLastAtOrBefore(boundaries, itemIndex);
