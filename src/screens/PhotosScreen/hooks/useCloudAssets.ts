import { useCallback, useEffect, useRef, useState } from 'react';
import { shallowEqual } from 'react-redux';
import { photosLocalDB } from 'src/services/photos/database/photosLocalDB';
import { useAppSelector } from 'src/store/hooks';
import { CloudPhotoItem } from '../types';
import { cloudEntryToPhotoItem } from '../utils/photoTimelineGroups';

export interface CloudAssetsResult {
  cloudItems: CloudPhotoItem[];
  reloadCloud: () => Promise<void>;
}

const MIN_RELOAD_COOLDOWN_MS = 2000;
const RELOAD_COOLDOWN_FACTOR = 2;

const areCloudItemListsEqual = (previousItems: CloudPhotoItem[], nextItems: CloudPhotoItem[]): boolean =>
  previousItems.length === nextItems.length &&
  previousItems.every((previousItem, index) => shallowEqual(previousItem, nextItems[index]));

export const useCloudAssets = (deviceFilterId?: string | null): CloudAssetsResult => {
  const [cloudItems, setCloudItems] = useState<CloudPhotoItem[]>([]);
  const cloudFetchRevision = useAppSelector((state) => state.photos.cloudFetchRevision);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isReloadRunningRef = useRef(false);
  const hasPendingReloadRef = useRef(false);
  const isDirectReloadPendingRef = useRef(false);
  const pendingReloadWaitersRef = useRef<(() => void)[]>([]);
  const isMountedRef = useRef(true);
  const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastReloadFinishedAtRef = useRef<number | null>(null);
  const lastReloadDurationMsRef = useRef(0);
  const finishCooldownRef = useRef<(() => void) | null>(null);

  const readCloudFromDB = useCallback(async () => {
    await photosLocalDB.init();
    const [allCloud, syncedRemoteIds] = await Promise.all([
      photosLocalDB.getAllCloudAssets(deviceFilterId ?? undefined),
      photosLocalDB.getSyncedRemoteFileIds(),
    ]);

    const deduplicated = allCloud.filter(
      (cloudEntry) => !syncedRemoteIds.has(cloudEntry.remoteFileId) && cloudEntry.livePhotoRole !== 'paired_video',
    );
    const nextItems = deduplicated.map(cloudEntryToPhotoItem);
    // Avoid rerenders when the new list is identical to the previous one (e.g., during a background sync tick)
    setCloudItems((prev) => (areCloudItemListsEqual(prev, nextItems) ? prev : nextItems));
  }, [deviceFilterId]);

  const readCloudFromDBRef = useRef(readCloudFromDB);
  readCloudFromDBRef.current = readCloudFromDB;

  const waitForCooldown = useCallback(
    (cooldownMs: number) =>
      new Promise<void>((resolve) => {
        const finishCooldown = () => {
          if (cooldownTimerRef.current) {
            clearTimeout(cooldownTimerRef.current);
          }
          cooldownTimerRef.current = null;
          finishCooldownRef.current = null;
          resolve();
        };
        finishCooldownRef.current = finishCooldown;
        cooldownTimerRef.current = setTimeout(finishCooldown, cooldownMs);
      }),
    [],
  );

  const runReload = useCallback(
    async (isCooldownSkipped: boolean) => {
      if (isReloadRunningRef.current) {
        hasPendingReloadRef.current = true;
        return;
      }
      isReloadRunningRef.current = true;
      try {
        let isFirstRun = true;
        do {
          const lastReloadFinishedAt = lastReloadFinishedAtRef.current;
          const isCooldownSkippedForThisRead = (isFirstRun && isCooldownSkipped) || isDirectReloadPendingRef.current;
          if (lastReloadFinishedAt !== null && !isCooldownSkippedForThisRead) {
            const cooldownMs = Math.max(
              MIN_RELOAD_COOLDOWN_MS,
              lastReloadDurationMsRef.current * RELOAD_COOLDOWN_FACTOR,
            );
            const remainingMs = lastReloadFinishedAt + cooldownMs - Date.now();
            if (remainingMs > 0 && isMountedRef.current) {
              await waitForCooldown(remainingMs);
            }
          }
          isFirstRun = false;
          if (!isMountedRef.current) {
            return;
          }
          hasPendingReloadRef.current = false;
          isDirectReloadPendingRef.current = false;
          const servedWaiters = pendingReloadWaitersRef.current;
          pendingReloadWaitersRef.current = [];
          try {
            const reloadStartedAt = Date.now();
            await readCloudFromDBRef.current();
            lastReloadFinishedAtRef.current = Date.now();
            lastReloadDurationMsRef.current = lastReloadFinishedAtRef.current - reloadStartedAt;
          } finally {
            servedWaiters.forEach((resolveWaiter) => resolveWaiter());
          }
        } while (hasPendingReloadRef.current && isMountedRef.current);
      } finally {
        isReloadRunningRef.current = false;
      }
    },
    [waitForCooldown],
  );

  const reloadCloudFromDB = useCallback(() => runReload(false), [runReload]);

  const reloadCloudNow = useCallback(() => {
    const reloadServed = new Promise<void>((resolve) => {
      pendingReloadWaitersRef.current.push(resolve);
    });
    hasPendingReloadRef.current = true;
    isDirectReloadPendingRef.current = true;
    if (finishCooldownRef.current) {
      finishCooldownRef.current();
    } else {
      runReload(true);
    }
    return reloadServed;
  }, [runReload]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      finishCooldownRef.current?.();
      pendingReloadWaitersRef.current.forEach((resolveWaiter) => resolveWaiter());
      pendingReloadWaitersRef.current = [];
    };
  }, []);

  useEffect(() => {
    setCloudItems([]);
    reloadCloudNow();
  }, [deviceFilterId, reloadCloudNow]);

  // Debounced reload during cloud history sync — parallel workers can fire many
  // rapid increments; coalescing them prevents FlashList from reconciling 2000+
  // item lists on every month completion
  useEffect(() => {
    debounceRef.current = setTimeout(reloadCloudFromDB, 500);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [reloadCloudFromDB, cloudFetchRevision]);

  return { cloudItems, reloadCloud: reloadCloudNow };
};
