import { useCallback, useEffect, useRef, useState } from 'react';
import { photosLocalDB } from 'src/services/photos/database/photosLocalDB';
import { useAppSelector } from 'src/store/hooks';
import { CloudPhotoItem } from '../types';
import { cloudEntryToPhotoItem, reuseUnchangedCloudItems } from '../utils/photoTimelineGroups';

export interface CloudAssetsResult {
  cloudItems: CloudPhotoItem[];
  reloadCloud: () => Promise<void>;
}

export const useCloudAssets = (deviceFilterId?: string | null): CloudAssetsResult => {
  const [cloudItems, setCloudItems] = useState<CloudPhotoItem[]>([]);
  const cloudFetchRevision = useAppSelector((state) => state.photos.cloudFetchRevision);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reloadCloudFromDB = useCallback(async () => {
    await photosLocalDB.init();
    const [allCloud, syncedRemoteIds] = await Promise.all([
      photosLocalDB.getAllCloudAssets(deviceFilterId ?? undefined),
      photosLocalDB.getSyncedRemoteFileIds(),
    ]);

    const deduplicated = allCloud.filter(
      (cloudEntry) => !syncedRemoteIds.has(cloudEntry.remoteFileId) && cloudEntry.livePhotoRole !== 'paired_video',
    );
    const nextItems = deduplicated.map(cloudEntryToPhotoItem);
    // Unchanged items keep their object, and an unchanged list keeps the previous array
    setCloudItems((previousItems) => reuseUnchangedCloudItems(previousItems, nextItems));
  }, [deviceFilterId]);

  useEffect(() => {
    setCloudItems([]);
    reloadCloudFromDB();
  }, [reloadCloudFromDB]);

  // Debounced reload during cloud history sync — parallel workers can fire many
  // rapid increments; coalescing them prevents FlashList from reconciling 2000+
  // item lists on every month completion
  useEffect(() => {
    debounceRef.current = setTimeout(reloadCloudFromDB, 500);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [reloadCloudFromDB, cloudFetchRevision]);

  return { cloudItems, reloadCloud: reloadCloudFromDB };
};
