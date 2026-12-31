import { useEffect, useMemo, useRef } from 'react';
import { useLanguage } from 'src/hooks/useLanguage';
import { useAppSelector } from 'src/store/hooks';
import { TimelineDateGroup } from '../components/PhotosTimeline';
import { PhotoDateGroup } from '../types';
import {
  createLocalGroupsCache,
  createMergedDaysCache,
  GroupSyncStatusInputs,
  groupAssetsByDate,
  groupCloudItemsByDay,
  mergeCloudIntoGroups,
} from '../utils/photoTimelineGroups';
import { useCloudAssets } from './useCloudAssets';
import { useLocalAssets } from './useLocalAssets';

export interface PhotosTimelineResult {
  timelineDateGroups: TimelineDateGroup[];
  syncStatusInputs: GroupSyncStatusInputs;
  isLoading: boolean;
  loadNextPage: () => void;
  reloadLocal: () => Promise<void>;
  reloadCloud: () => Promise<void>;
}

export const usePhotosTimeline = (deviceFilterId?: string | null): PhotosTimelineResult => {
  const {
    assets,
    isLoading,
    hasLoadedLocalAssetsOnce,
    syncedIds,
    cloudDeletedIds,
    burstRepresentativeIdSet,
    incompleteUploadBurstIdSet: incompleteBurstIdSet,
    localDeletionDetectedCount,
    loadNextPage,
    reload: reloadLocal,
  } = useLocalAssets();
  const { cloudItems, reloadCloud } = useCloudAssets(deviceFilterId);
  const language = useLanguage();
  const currentDeviceId = useAppSelector((state) => state.photos.deviceId);
  const showLocalAssets = deviceFilterId == null || deviceFilterId === currentDeviceId;

  // When local assets are deleted, their asset_sync entries are removed so the cloud
  // copies become visible as cloud-only. Reload the cloud view to reflect that.
  useEffect(() => {
    if (localDeletionDetectedCount > 0) {
      reloadCloud();
    }
  }, [localDeletionDetectedCount, reloadCloud]);

  const syncStatus = useAppSelector((state) => state.photos.syncStatus);
  const sessionTotalAssets = useAppSelector((state) => state.photos.sessionTotalAssets);
  const sessionUploadedAssets = useAppSelector((state) => state.photos.sessionUploadedAssets);
  const sessionBlockedAssets = useAppSelector((state) => state.photos.sessionBlockedAssets);
  const isFetchingCloudHistory = useAppSelector((state) => state.photos.isFetchingCloudHistory);
  const isPaused = useAppSelector((state) => state.photos.isPaused);
  const pendingBackupAssets = useAppSelector((state) => state.photos.pendingBackupAssets);
  const disabledReason = useAppSelector((state) => state.photos.disabledReason);
  const assetUploadErroredCount = useAppSelector((state) => state.photos.assetUploadErroredCount);

  const localGroupsCacheRef = useRef(createLocalGroupsCache());
  const mergedDaysCacheRef = useRef(createMergedDaysCache());
  const previousMergedGroupsRef = useRef<PhotoDateGroup[]>([]);

  const localGroups = useMemo(
    () =>
      showLocalAssets
        ? groupAssetsByDate(
            assets,
            syncedIds,
            burstRepresentativeIdSet,
            incompleteBurstIdSet,
            cloudDeletedIds,
            localGroupsCacheRef.current,
          )
        : [],
    [showLocalAssets, assets, syncedIds, burstRepresentativeIdSet, incompleteBurstIdSet, cloudDeletedIds, language],
  );

  const readyToMergeCloud = !showLocalAssets || hasLoadedLocalAssetsOnce;

  const mergeableCloudItems = useMemo(() => (readyToMergeCloud ? cloudItems : []), [cloudItems, readyToMergeCloud]);

  const cloudByDay = useMemo(() => groupCloudItemsByDay(mergeableCloudItems), [mergeableCloudItems]);

  const mergedGroups = useMemo(() => {
    const nextGroups = mergeCloudIntoGroups(localGroups, cloudByDay, mergedDaysCacheRef.current);
    const previousGroups = previousMergedGroupsRef.current;
    const isUnchanged =
      nextGroups.length === previousGroups.length &&
      nextGroups.every((group, index) => group === previousGroups[index]);
    if (isUnchanged) {
      return previousGroups;
    }
    previousMergedGroupsRef.current = nextGroups;
    return nextGroups;
  }, [localGroups, cloudByDay, language]);

  const timelineDateGroups = useMemo(() => mergedGroups.map((group) => ({ group })), [mergedGroups]);

  const syncStatusInputs = useMemo(() => {
    const sessionProcessedAssets = sessionUploadedAssets + sessionBlockedAssets;
    const sessionRemaining = Math.max(0, sessionTotalAssets - sessionProcessedAssets);
    const pausedFromColdStart = isPaused && sessionTotalAssets === 0 && sessionUploadedAssets === 0;
    const remainingCount = pausedFromColdStart ? pendingBackupAssets : sessionRemaining;
    const backupProgress = sessionTotalAssets > 0 ? sessionProcessedAssets / sessionTotalAssets : undefined;
    return {
      syncStatus,
      remainingCount,
      backupProgress,
      isFetchingCloudHistory,
      isPaused,
      disabledReason,
      assetUploadErroredCount,
    };
  }, [
    syncStatus,
    sessionTotalAssets,
    sessionUploadedAssets,
    sessionBlockedAssets,
    isFetchingCloudHistory,
    isPaused,
    pendingBackupAssets,
    disabledReason,
    assetUploadErroredCount,
  ]);

  return { timelineDateGroups, syncStatusInputs, isLoading, loadNextPage, reloadLocal, reloadCloud };
};
