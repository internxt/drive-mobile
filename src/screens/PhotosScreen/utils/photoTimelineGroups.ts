import * as MediaLibrary from 'expo-media-library/legacy';
import { isVideoExtension } from 'src/services/drive/file/utils/exifHelpers';
import { CloudAssetEntry } from 'src/services/photos/database/photosLocalDB';
import { isLivePhotoAsset } from 'src/services/photos/livePhoto.constants';
import { resolveAssetCreationTime } from 'src/services/photos/utils/resolveAssetCreationTime';
import { PhotosDisabledReason, PhotoSyncStatus } from 'src/store/slices/photos';
import { GroupSyncStatus } from '../components/GroupHeader/PhotosGroupHeader';
import { TimelineDateGroup } from '../components/PhotosTimeline';
import { CloudPhotoItem, PhotoBackupState, PhotoDateGroup, PhotoItem, TimelinePhotoItem } from '../types';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const formatVideoDuration = (seconds: number): string => {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

export const getDateLabel = (date: Date, now: Date): string => {
  const todayDateString = now.toDateString();
  const yesterDateString = new Date(now.getTime() - MS_PER_DAY).toDateString();

  if (date.toDateString() === todayDateString) return 'Today';
  if (date.toDateString() === yesterDateString) return 'Yesterday';

  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
  }

  return date.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
};

export const assetToPhotoItem = (
  asset: MediaLibrary.Asset,
  syncedIds: Set<string>,
  burstRepresentativeIdSet?: Set<string>,
  incompleteBurstIdSet?: Set<string>,
  cloudDeletedIds?: Set<string>,
): PhotoItem => {
  let backupState: PhotoBackupState;
  if (syncedIds.has(asset.id)) {
    backupState = 'backed';
  } else if (cloudDeletedIds?.has(asset.id)) {
    backupState = 'cloud-deleted';
  } else {
    backupState = 'not-backed';
  }

  const isVideo = asset.mediaType === MediaLibrary.MediaType.video;
  return {
    id: asset.id,
    type: 'local',
    uri: asset.uri,
    createdAt: asset.creationTime,
    modificationTime: asset.modificationTime,
    backupState,
    mediaType: isVideo ? 'video' : 'photo',
    duration: isVideo ? formatVideoDuration(asset.duration) : undefined,
    isLivePhoto: isLivePhotoAsset(asset),
    isBurst: burstRepresentativeIdSet?.has(asset.id) ?? false,
    isBurstUploadIncomplete: incompleteBurstIdSet?.has(asset.id) ?? false,
  };
};

export const groupAssetsByDate = (
  assets: MediaLibrary.Asset[],
  syncedIds: Set<string>,
  burstRepresentativeIdSet?: Set<string>,
  incompleteBurstIdSet?: Set<string>,
  cloudDeletedIds?: Set<string>,
): PhotoDateGroup[] => {
  const now = new Date();
  const groupMap = new Map<string, { label: string; photos: PhotoItem[] }>();

  for (const asset of assets) {
    const date = new Date(asset.creationTime);
    const groupKey = date.toDateString();

    let group = groupMap.get(groupKey);
    if (!group) {
      group = { label: getDateLabel(date, now), photos: [] };
      groupMap.set(groupKey, group);
    }
    group.photos.push(
      assetToPhotoItem(asset, syncedIds, burstRepresentativeIdSet, incompleteBurstIdSet, cloudDeletedIds),
    );
  }

  return Array.from(groupMap.entries()).map(([key, { label, photos }]) => ({
    id: key,
    label,
    photos,
  }));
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

export const mergeCloudIntoGroups = (localGroups: PhotoDateGroup[], cloudItems: CloudPhotoItem[]): PhotoDateGroup[] => {
  if (cloudItems.length === 0) return localGroups;

  const now = new Date();

  const cloudByKey = new Map<string, CloudPhotoItem[]>();
  for (const item of cloudItems) {
    const key = new Date(item.folderDate).toDateString();
    let list = cloudByKey.get(key);
    if (!list) {
      list = [];
      cloudByKey.set(key, list);
    }
    list.push(item);
  }

  const processedKeys = new Set<string>();
  const result: PhotoDateGroup[] = localGroups.map((group) => {
    processedKeys.add(group.id);
    const extra = cloudByKey.get(group.id);
    if (!extra) {
      return group; // no cloud additions — preserve reference so FlashList skips these cells
    }
    return { ...group, photos: sortByRealTimeDesc([...group.photos, ...extra]) };
  });

  for (const [key, photos] of cloudByKey) {
    if (processedKeys.has(key)) continue;
    const date = new Date(key);
    result.push({ id: key, label: getDateLabel(date, now), photos: sortByRealTimeDesc(photos) });
  }

  return result
    .map((group) => ({ group, time: new Date(group.id).getTime() }))
    .sort((a, b) => b.time - a.time)
    .map(({ group }) => group);
};

/** Keeps the cloud items whose folder date falls on a local day after the day of `timestamp`. */
export const filterCloudItemsAfterDayOf = (cloudItems: CloudPhotoItem[], timestamp: number): CloudPhotoItem[] => {
  const nextDayStart = new Date(timestamp);
  nextDayStart.setHours(0, 0, 0, 0);
  nextDayStart.setDate(nextDayStart.getDate() + 1);
  const nextDayStartTime = nextDayStart.getTime();
  return cloudItems.filter((item) => item.folderDate >= nextDayStartTime);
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

    const keptPhotos: TimelinePhotoItem[] = [];
    for (const photo of timelineGroup.group.photos) {
      if (photo.id === firstVisiblePhotoId) {
        isBeforeFirstVisiblePhoto = false;
      }
      if (isBeforeFirstVisiblePhoto && !displayedPhotoIds.has(photo.id)) {
        hasWithheldPhotos = true;
        continue;
      }
      keptPhotos.push(photo);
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
