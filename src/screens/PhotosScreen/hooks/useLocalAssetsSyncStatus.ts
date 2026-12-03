import { throttle } from 'lodash';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { areSetsEqual } from 'src/helpers/sets';
import { photosLocalDB } from 'src/services/photos/database/photosLocalDB';
import { useAppSelector } from 'src/store/hooks';

const UPLOADED_ASSETS_REFRESH_INTERVAL_MS = 2000;

export interface LocalAssetsSyncStatusResult {
  syncedIds: Set<string>;
  cloudDeletedIds: Set<string>;
  incompleteUploadBurstIdSet: Set<string>;
}

/**
 * Backup-status overlay for the local timeline, read from the local photos database.
 *
 * @param assetIds - Ids of the currently loaded local assets to look up.
 * @returns Which of those ids are synced, cloud-deleted, or part of an incomplete burst upload.
 */
export const useLocalAssetsSyncStatus = (assetIds: string[]): LocalAssetsSyncStatusResult => {
  const [syncedIds, setSyncedIds] = useState<Set<string>>(new Set());
  const [cloudDeletedIds, setCloudDeletedIds] = useState<Set<string>>(new Set());
  const [incompleteUploadBurstIdSet, setIncompleteUploadBurstIdSet] = useState<Set<string>>(new Set());

  const syncStatus = useAppSelector((state) => state.photos.syncStatus);
  const sessionUploadedAssets = useAppSelector((state) => state.photos.sessionUploadedAssets);
  const isFetchingCloudHistory = useAppSelector((state) => state.photos.isFetchingCloudHistory);
  const cloudFetchRevision = useAppSelector((state) => state.photos.cloudFetchRevision);

  const refreshFromDB = useCallback(async () => {
    if (assetIds.length === 0) {
      return;
    }
    await photosLocalDB.init();
    const entries = await photosLocalDB.getSyncedEntries(assetIds);
    const synced = new Set<string>();
    const cloudDeleted = new Set<string>();
    for (const [id, info] of entries) {
      if (info.status === 'cloud_deleted' || info.status === 'deleted') {
        cloudDeleted.add(id);
      } else if (info.status === 'synced') {
        synced.add(id);
      } else if (info.status === 'error') {
        // to not mark as synced, but still track as known asset
        // leave this to fill if we add a Icon for error state in the future
      }
    }
    // Avoid rerenders when the new list is identical to the previous one (e.g., during a background sync tick)
    setSyncedIds((prev) => (areSetsEqual(prev, synced) ? prev : synced));
    setCloudDeletedIds((prev) => (areSetsEqual(prev, cloudDeleted) ? prev : cloudDeleted));

    const incompleteBursts = await photosLocalDB.getIncompleteBurstAssets();
    const incompleteBurstIds = new Set(incompleteBursts.map((burst) => burst.assetId));
    setIncompleteUploadBurstIdSet((prev) => (areSetsEqual(prev, incompleteBurstIds) ? prev : incompleteBurstIds));
  }, [assetIds]);

  const latestRefreshRef = useRef(refreshFromDB);
  latestRefreshRef.current = refreshFromDB;

  const throttledRefresh = useMemo(
    () =>
      throttle(() => latestRefreshRef.current(), UPLOADED_ASSETS_REFRESH_INTERVAL_MS, {
        leading: false,
        trailing: true,
      }),
    [],
  );

  useEffect(() => {
    refreshFromDB();
  }, [refreshFromDB, syncStatus, isFetchingCloudHistory, cloudFetchRevision]);

  useEffect(() => {
    throttledRefresh();
  }, [throttledRefresh, sessionUploadedAssets]);

  useEffect(() => () => throttledRefresh.cancel(), [throttledRefresh]);

  return { syncedIds, cloudDeletedIds, incompleteUploadBurstIdSet };
};
