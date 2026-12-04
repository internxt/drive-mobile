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

const createPendingReload = (isImmediate: boolean) => {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const completion = new Promise<void>((resolveCompletion, rejectCompletion) => {
    resolve = resolveCompletion;
    reject = rejectCompletion;
  });
  return { isImmediate, completion, resolve, reject };
};

const areCloudItemListsEqual = (previousItems: CloudPhotoItem[], nextItems: CloudPhotoItem[]): boolean =>
  previousItems.length === nextItems.length &&
  previousItems.every((previousItem, index) => shallowEqual(previousItem, nextItems[index]));

export const useCloudAssets = (deviceFilterId?: string | null): CloudAssetsResult => {
  const [cloudItems, setCloudItems] = useState<CloudPhotoItem[]>([]);
  const cloudFetchRevision = useAppSelector((state) => state.photos.cloudFetchRevision);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isReloadRunningRef = useRef(false);
  const pendingReloadRef = useRef<ReturnType<typeof createPendingReload> | null>(null);
  const isMountedRef = useRef(true);
  const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastReloadFinishedAtRef = useRef<number | null>(null);
  const lastReloadDurationMsRef = useRef(0);
  const finishCooldownRef = useRef<(() => void) | null>(null);

  const readCloudFromDB = useCallback(async () => {
    await photosLocalDB.init();
    const [cloudAssets, syncedIds] = await Promise.allSettled([
      photosLocalDB.getAllCloudAssets(deviceFilterId ?? undefined),
      photosLocalDB.getSyncedRemoteFileIds(),
    ]);
    if (cloudAssets.status === 'rejected') {
      throw cloudAssets.reason;
    }
    if (syncedIds.status === 'rejected') {
      throw syncedIds.reason;
    }
    const allCloud = cloudAssets.value;
    const syncedRemoteIds = syncedIds.value;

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

  const drainReloads = useCallback(async () => {
    isReloadRunningRef.current = true;
    try {
      while (pendingReloadRef.current && isMountedRef.current) {
        const pendingReload = pendingReloadRef.current;
        const lastReloadFinishedAt = lastReloadFinishedAtRef.current;
        if (lastReloadFinishedAt !== null && !pendingReload.isImmediate) {
          const cooldownMs = Math.max(MIN_RELOAD_COOLDOWN_MS, lastReloadDurationMsRef.current * RELOAD_COOLDOWN_FACTOR);
          const remainingMs = lastReloadFinishedAt + cooldownMs - Date.now();
          if (remainingMs > 0) {
            await waitForCooldown(remainingMs);
          }
        }
        if (pendingReloadRef.current !== pendingReload) {
          continue;
        }

        // Requests can join this read until it starts. Later requests need a fresh read.
        pendingReloadRef.current = null;
        const reloadStartedAt = Date.now();
        try {
          await readCloudFromDBRef.current();
          pendingReload.resolve();
        } catch (error) {
          pendingReload.reject(error);
        }
        lastReloadFinishedAtRef.current = Date.now();
        lastReloadDurationMsRef.current = lastReloadFinishedAtRef.current - reloadStartedAt;
      }
    } finally {
      isReloadRunningRef.current = false;
    }
  }, [waitForCooldown]);

  const runReload = useCallback(
    (isImmediate: boolean) => {
      if (!isMountedRef.current) {
        return Promise.resolve();
      }
      const pendingReload = pendingReloadRef.current ?? createPendingReload(isImmediate);
      pendingReloadRef.current = pendingReload;
      if (isImmediate) {
        pendingReload.isImmediate = true;
        finishCooldownRef.current?.();
      }
      if (!isReloadRunningRef.current) {
        void drainReloads();
      }
      return pendingReload.completion;
    },
    [drainReloads],
  );

  const reloadCloudFromDB = useCallback(() => runReload(false), [runReload]);

  const reloadCloudNow = useCallback(() => runReload(true), [runReload]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      pendingReloadRef.current?.resolve();
      pendingReloadRef.current = null;
      finishCooldownRef.current?.();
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
