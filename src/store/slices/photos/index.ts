import { AxiosResponseError } from '@internxt/sdk/dist/shared/types/errors';
import { AnyAction, createAsyncThunk, createSlice, PayloadAction, ThunkDispatch } from '@reduxjs/toolkit';
import appService from 'src/services/AppService';
import asyncStorageService from 'src/services/AsyncStorageService';
import errorService from 'src/services/ErrorService';
import fileSystemService from 'src/services/FileSystemService';
import { networkMonitorService, NetworkStateType } from 'src/services/NetworkMonitorService';
import { HTTP_PAYMENT_REQUIRED } from 'src/services/common/httpStatusCodes';
import { PhotoAssetScanner } from 'src/services/photos/PhotoAssetScanner';
import { photoCloudBrowser } from 'src/services/photos/PhotoCloudBrowser';
import { PhotoDeduplicator } from 'src/services/photos/PhotoDeduplicator';
import { PhotoDeviceManager } from 'src/services/photos/PhotoDeviceId';
import { photoSyncManifestService } from 'src/services/photos/PhotoSyncManifestService';
import { PhotoUploadQueue } from 'src/services/photos/PhotoUploadQueue';
import { PhotosDatabaseClosedError } from 'src/services/photos/errors';
import { BurstNativeModule } from 'src/services/photos/burst/BurstNativeModule';
import { photosLocalDB } from 'src/services/photos/database/photosLocalDB';
import { photosDeviceService } from 'src/services/photos/photosDeviceService';
import {
  isPermissionActive,
  photoPermissionService,
  PhotoPermissionStatus,
} from 'src/services/photos/photoPermissionService';
import { paymentsActions } from 'src/store/slices/payments';
import { AsyncStorageKey } from 'src/types';
import { logger } from '../../../services/common';
import { RootState } from '../../index';
import { hasPhotosFeatureAccess } from './selectors';
import {
  evaluateNetworkPause,
  hasIncompleteBackupWork,
  refreshDeviceStorageBlockedCount,
  refreshNotUploadedCounts,
  runUploadThunk,
} from './thunks/upload';
export { uploadAssetsManuallyThunk } from './thunks/upload';
export { runUploadThunk };

export type PhotoNetworkCondition = 'wifi-only' | 'wifi-and-data';
export type PhotoSyncStatus =
  | 'idle'
  | 'scanning'
  | 'uploading'
  | 'pausing'
  | 'synced'
  | 'paused'
  | 'paused-no-wifi'
  | 'paused-no-connection'
  | 'error';
export type PhotosDisabledReason = 'quota-exceeded' | 'plan-restricted' | null;

export interface ICloudOnlyBannerDismissal {
  dismissedAt: number;
  assetCount: number;
}

export interface PhotosState {
  enabled: boolean;
  networkCondition: PhotoNetworkCondition;
  /** iOS only: whether the backup may download originals that are only in iCloud. */
  isICloudDownloadEnabled: boolean;
  permissionStatus: PhotoPermissionStatus;
  syncStatus: PhotoSyncStatus;
  isPaused: boolean;
  pendingBackupAssets: number;
  totalScannedAssets: number;
  totalAssetsUploaded: number;
  uploadProgressById: Record<string, number>;
  burstUploadProgressById: Record<string, { uploaded: number; total: number }>;
  uploadingAssetIds: string[];
  sessionCompletedAssetIds: string[];
  deviceId: string | null;
  photosBucket: string | null;
  sessionTotalAssets: number;
  sessionUploadedAssets: number;
  sessionBlockedAssets: number;
  cloudFetchRevision: number;
  isFetchingCloudHistory: boolean;
  disabledReason: PhotosDisabledReason;
  assetUploadErroredCount: number;
  iCloudOnlyAssetCount: number;
  iCloudOnlyBannerDismissal: ICloudOnlyBannerDismissal | null;
  isICloudOnlyBannerDismissedInSession: boolean;
  /** iOS only: assets that can't be downloaded from iCloud because the device is full. */
  deviceStorageBlockedAssetCount: number;
  isDeviceStorageBannerDismissed: boolean;
  /** Free bytes in the device the last time an asset didn't fit, or null if unknown. */
  freeSpaceWhenStorageFull: number | null;
}

const initialState: PhotosState = {
  enabled: false,
  networkCondition: 'wifi-only',
  isICloudDownloadEnabled: true,
  permissionStatus: 'undetermined',
  syncStatus: 'idle',
  isPaused: false,
  pendingBackupAssets: 0,
  totalScannedAssets: 0,
  totalAssetsUploaded: 0,
  uploadProgressById: {},
  burstUploadProgressById: {},
  uploadingAssetIds: [],
  sessionCompletedAssetIds: [],
  deviceId: null,
  photosBucket: null,
  sessionTotalAssets: 0,
  sessionUploadedAssets: 0,
  sessionBlockedAssets: 0,
  cloudFetchRevision: 0,
  isFetchingCloudHistory: false,
  disabledReason: null,
  assetUploadErroredCount: 0,
  iCloudOnlyAssetCount: 0,
  iCloudOnlyBannerDismissal: null,
  isICloudOnlyBannerDismissedInSession: false,
  deviceStorageBlockedAssetCount: 0,
  isDeviceStorageBannerDismissed: false,
  freeSpaceWhenStorageFull: null,
};

const MIN_FREED_SPACE_TO_RETRY_BYTES = 100 * 1024 * 1024;

const persistPhotosSettings = async (state: PhotosState): Promise<void> => {
  const {
    enabled,
    networkCondition,
    isICloudDownloadEnabled,
    permissionStatus,
    isPaused,
    deviceId,
    photosBucket,
    totalAssetsUploaded,
    pendingBackupAssets,
    iCloudOnlyBannerDismissal,
  } = state;
  await asyncStorageService.saveItem(
    AsyncStorageKey.PhotosSettings,
    JSON.stringify({
      enabled,
      networkCondition,
      isICloudDownloadEnabled,
      permissionStatus,
      isPaused,
      deviceId,
      photosBucket,
      totalAssetsUploaded,
      pendingBackupAssets,
      iCloudOnlyBannerDismissal,
    }),
  );
};

let unsubscribeNetworkRecovery: (() => void) | null = null;
let unsubscribeCloudIndexUpdates: (() => void) | null = null;

export const hydratePhotosStateThunk = createAsyncThunk<void, void, { state: RootState }>(
  'photos/setState',
  async (_, { dispatch, getState }) => {
    unsubscribeNetworkRecovery?.();
    unsubscribeNetworkRecovery = networkMonitorService.subscribe((networkState) => {
      const { enabled, isPaused, syncStatus, networkCondition } = getState().photos;
      const isWaitingForNetwork = syncStatus === 'paused-no-wifi' || syncStatus === 'paused-no-connection';
      if (!enabled || isPaused || !isWaitingForNetwork) {
        return;
      }
      if (evaluateNetworkPause(networkState, networkCondition) === null) {
        logger.info('[Photos] Network recovered — resuming backup cycle');
        dispatch(runBackupCycleThunk());
      }
    });

    unsubscribeCloudIndexUpdates?.();
    unsubscribeCloudIndexUpdates = photoCloudBrowser.subscribeToCloudIndexUpdates(() => {
      dispatch(photosSlice.actions.incrementCloudFetchRevision());
    });

    await photosLocalDB.init();
    await Promise.all([
      photosLocalDB.clearUploadBlocks('icloud_only'),
      photosLocalDB.clearUploadBlocks('device_storage'),
    ]).catch((error) => logger.warn(`[Photos] Failed to release the assets on hold: ${error}`));
    const persistedState = await asyncStorageService.getItem(AsyncStorageKey.PhotosSettings);

    if (persistedState) {
      try {
        const parsed = JSON.parse(persistedState) as Partial<PhotosState>;
        const {
          enabled,
          networkCondition,
          isICloudDownloadEnabled,
          permissionStatus,
          isPaused,
          deviceId,
          photosBucket,
          totalAssetsUploaded,
          pendingBackupAssets,
          iCloudOnlyBannerDismissal,
        } = parsed;
        const stable = {
          enabled,
          networkCondition,
          isICloudDownloadEnabled,
          permissionStatus,
          isPaused,
          deviceId,
          photosBucket,
          totalAssetsUploaded,
          pendingBackupAssets,
          iCloudOnlyBannerDismissal,
        };
        const defined = Object.fromEntries(
          Object.entries(stable).filter(([, v]) => v !== undefined),
        ) as Partial<PhotosState>;
        dispatch(photosSlice.actions.setState(defined));
      } catch (error) {
        logger.error('Failed to parse photos settings from storage', { error });
      }
    }
  },
);

export const enableBackupThunk = createAsyncThunk<
  { isGranted: boolean; permissionStatus: PhotoPermissionStatus },
  void,
  { state: RootState }
>('photos/enableBackup', async (_, { getState, dispatch }) => {
  if (!hasPhotosFeatureAccess(getState())) {
    return { isGranted: false, permissionStatus: getState().photos.permissionStatus };
  }

  const currentStatus = await photoPermissionService.getStatus();

  let permissionStatus: PhotoPermissionStatus;
  if (isPermissionActive(currentStatus)) {
    permissionStatus = currentStatus;
  } else {
    permissionStatus = await photoPermissionService.requestPermission();
  }

  const isGranted = isPermissionActive(permissionStatus);
  const state = getState().photos;
  const updated: PhotosState = { ...state, enabled: isGranted, permissionStatus };
  dispatch(photosSlice.actions.setState({ enabled: isGranted, permissionStatus }));

  await persistPhotosSettings(updated);

  if (isGranted) {
    dispatch(runBackupCycleThunk());
  }

  return { isGranted, permissionStatus };
});

export const disableBackupThunk = createAsyncThunk<void, void, { state: RootState }>(
  'photos/disableBackup',
  async (_, { getState, dispatch }) => {
    const state = getState().photos;
    dispatch(photosSlice.actions.setEnabled(false));
    await persistPhotosSettings({ ...state, enabled: false });
  },
);

export const checkPermissionRevocationThunk = createAsyncThunk<void, void, { state: RootState }>(
  'photos/checkPermissionRevocation',
  async (_, { getState, dispatch }) => {
    const { enabled } = getState().photos;
    if (!enabled) {
      return;
    }

    const status = await photoPermissionService.getStatus();
    if (status === 'denied') {
      await dispatch(disableBackupThunk());
      dispatch(photosSlice.actions.setPermissionStatus('denied'));
    } else {
      dispatch(photosSlice.actions.setPermissionStatus(status));
    }
  },
);

export const initDeviceIdThunk = createAsyncThunk<string, void, { state: RootState }>(
  'photos/initDeviceId',
  async (_, { getState, dispatch }) => {
    try {
      const { deviceId, bucket } = await PhotoDeviceManager.ensureDeviceFolder();
      dispatch(photosSlice.actions.setDeviceId(deviceId));
      dispatch(photosSlice.actions.setPhotosBucket(bucket));
      await persistPhotosSettings(getState().photos);
      return deviceId;
    } catch (err) {
      if (err instanceof AxiosResponseError && err.status === HTTP_PAYMENT_REQUIRED) {
        dispatch(paymentsActions.setPhotosAccess(false));
      }
      throw err;
    }
  },
);

export const restoreLocalDbFromManifestThunk = createAsyncThunk<void, void, { state: RootState }>(
  'photos/restoreLocalDbFromManifest',
  async (_, { getState }) => {
    const { deviceId, photosBucket } = getState().photos;
    if (!deviceId || !photosBucket) {
      return;
    }

    const hasLocalState = await photosLocalDB.hasAnyAssetSyncEntry();
    if (hasLocalState) {
      return;
    }

    logger.info('[Manifest] asset_sync is empty — checking for a same-device manifest to restore');
    await photoSyncManifestService.restoreManifest(deviceId);
  },
);

export const runDiscoveryThunk = createAsyncThunk<void, void, { state: RootState }>(
  'photos/runDiscovery',
  async (_, { getState, dispatch }) => {
    const { enabled, syncStatus } = getState().photos;
    if (!enabled || syncStatus === 'scanning' || PhotoUploadQueue.isCycleRunning()) {
      return;
    }

    logger.info('[Discovery] Starting discovery cycle');
    dispatch(photosSlice.actions.setSyncStatus('scanning'));
    try {
      await photosLocalDB.init();
      const scannedAssets = await PhotoAssetScanner.scanAll();
      const { newAssets, editedAssets } = await PhotoDeduplicator.getAssetsToSync(scannedAssets);

      // BURST: detect which pending assets are burst representatives (iOS only, one batched native call).
      const allPendingIds = [...newAssets, ...editedAssets].map((a) => a.id);
      const burstRepresentativeIds = await BurstNativeModule.getBurstRepresentativeIds(allPendingIds);
      const burstIdSet = new Set(burstRepresentativeIds);

      const transformToPendingEntry = (asset: (typeof newAssets)[number]) => ({
        assetId: asset.id,
        mediaInfo: {
          fileName: asset.filename,
          creationTime: asset.creationTime,
          width: asset.width,
          height: asset.height,
          duration: asset.duration,
          mediaType: asset.mediaType,
          isLivePhoto: asset.mediaSubtypes?.includes('livePhoto') ?? false,
          isBurst: burstIdSet.has(asset.id),
        },
      });

      await Promise.all([
        photosLocalDB.markPendingBulk(newAssets.map(transformToPendingEntry)),
        photosLocalDB.markPendingEditBulk(editedAssets.map(transformToPendingEntry)),
      ]);
      const localAssetIdSet = new Set(scannedAssets.map((a) => a.id));
      const orphanedAssetsSyncRemovedCount = await photoCloudBrowser.cleanupOrphanedAssetSync(
        localAssetIdSet,
        getState().photos.deviceId,
      );
      if (orphanedAssetsSyncRemovedCount > 0) {
        logger.info(
          `[Discovery] Removed ${orphanedAssetsSyncRemovedCount} asset_sync entries for locally deleted assets`,
        );
      }

      const allPendingAssets = await photosLocalDB.getPendingAssets();
      dispatch(
        photosSlice.actions.setDiscoveryResult({
          pendingBackupAssets: allPendingAssets.length,
          totalScannedAssets: scannedAssets.length,
        }),
      );

      dispatch(photosSlice.actions.setSyncStatus(PhotoUploadQueue.isCycleRunning() ? 'uploading' : 'idle'));
      logger.info(
        `[Discovery] Complete — scanned: ${scannedAssets.length}, new: ${newAssets.length}, edited: ${editedAssets.length}`,
      );
    } catch (error) {
      if (error instanceof PhotosDatabaseClosedError) {
        logger.info('[Discovery] Stopped: database closed');
        return;
      }
      logger.error('[Discovery] Failed', { error });
      dispatch(photosSlice.actions.setSyncStatus('error'));
    }
  },
);

export const runFullCloudHistorySyncThunk = createAsyncThunk<void, { force?: boolean } | void, { state: RootState }>(
  'photos/runFullCloudHistorySync',
  async (args, { getState, dispatch }) => {
    const force = args?.force ?? false;
    logger.info('[CloudHistorySync] Starting full cloud history sync');
    dispatch(photosSlice.actions.setIsFetchingCloudHistory(true));
    try {
      await photosLocalDB.init();

      const seededDayFolders = await photosLocalDB.seedDayFoldersFromCloudAssets();
      if (seededDayFolders > 0) {
        logger.info(`[CloudDelta] Seeded ${seededDayFolders} day folder(s) from the local cloud index`);
      }

      const cycleStartedAt = Date.now();
      try {
        await photoCloudBrowser.syncAllHistory({
          force,
          onMonthFetched: () => dispatch(photosSlice.actions.incrementCloudFetchRevision()),
          isCancelled: () => !getState().photos.enabled,
          currentDeviceId: getState().photos.deviceId ?? undefined,
        });
        logger.info('[CloudHistorySync] Full history sync complete');
      } catch (error) {
        if (error instanceof PhotosDatabaseClosedError) {
          throw error;
        }
        logger.error('[CloudHistorySync] Full history sync failed, running the delta anyway', { error });
      }

      await photoCloudBrowser.syncDeltaChanges({
        isCancelled: () => !getState().photos.enabled,
        currentDeviceId: getState().photos.deviceId ?? undefined,
        onMonthFetched: () => dispatch(photosSlice.actions.incrementCloudFetchRevision()),
        skipMonthsCheckedSince: cycleStartedAt,
      });
    } catch (error) {
      if (error instanceof PhotosDatabaseClosedError) {
        logger.info('[CloudHistorySync] Stopped: database closed');
        return;
      }
      logger.error('[CloudHistorySync] Error during full cloud history sync', { error });
    } finally {
      dispatch(photosSlice.actions.setIsFetchingCloudHistory(false));
    }
  },
  {
    condition: (_, { getState }) => getState().photos.enabled && !getState().photos.isFetchingCloudHistory,
  },
);

/** Releases the assets that didn't fit in the device so the next upload tries them again. */
const retryDeviceStorageBlocks = async (dispatch: ThunkDispatch<RootState, unknown, AnyAction>): Promise<void> => {
  await photosLocalDB.clearUploadBlocks('device_storage');
  dispatch(photosSlice.actions.setDeviceStorageBlockedAssetCount(0));
  dispatch(photosSlice.actions.setIsDeviceStorageBannerDismissed(false));
  dispatch(photosSlice.actions.resetSessionBlockedAssets());
};

const releaseDeviceStorageBlocksIfSpaceWasFreed = async (
  photosState: PhotosState,
  dispatch: ThunkDispatch<RootState, unknown, AnyAction>,
): Promise<void> => {
  const { deviceStorageBlockedAssetCount, freeSpaceWhenStorageFull } = photosState;
  if (deviceStorageBlockedAssetCount === 0) {
    return;
  }
  try {
    const freedSpace = (await fileSystemService.getFreeSpace()) - (freeSpaceWhenStorageFull ?? 0);
    if (freedSpace >= MIN_FREED_SPACE_TO_RETRY_BYTES) {
      logger.info('[Photos] Device storage was freed, retrying the assets that did not fit');
      await photosLocalDB.clearUploadBlocks('device_storage');
      dispatch(photosSlice.actions.setDeviceStorageBlockedAssetCount(0));
      dispatch(photosSlice.actions.resetSessionBlockedAssets());
    }
  } catch (error) {
    logger.warn(`[Photos] Failed to check whether device storage was freed: ${error}`);
  }
};

export const forceRefreshThunk = createAsyncThunk<void, void, { state: RootState }>(
  'photos/forceRefresh',
  async (_, { getState, dispatch }) => {
    const { enabled, syncStatus, isFetchingCloudHistory } = getState().photos;
    if (!enabled || syncStatus === 'scanning' || syncStatus === 'uploading' || isFetchingCloudHistory) {
      logger.info(
        `[ForceRefresh] Skipped — enabled: ${enabled}, syncStatus: ${syncStatus}, isFetchingCloudHistory: ${isFetchingCloudHistory}`,
      );
      return;
    }

    logger.info('[ForceRefresh] Starting — dispatching cloud sync (force) + local discovery');
    await dispatch(initDeviceIdThunk());
    dispatch(runFullCloudHistorySyncThunk({ force: true }));

    await photosLocalDB.resetErrorsToPending();
    await photosLocalDB.resetPairedVideoAttempts();
    await photosLocalDB.clearUploadBlocks('icloud_only');
    await retryDeviceStorageBlocks(dispatch);
    dispatch(photosSlice.actions.setAssetUploadErroredCount(await photosLocalDB.getAssetUploadErroredCount()));
    await dispatch(runDiscoveryThunk()).unwrap();
    const pending = getState().photos.pendingBackupAssets;
    const hasIncompleteWork = await hasIncompleteBackupWork();
    if (pending > 0 || hasIncompleteWork) {
      logger.info(
        `[ForceRefresh] Discovery found ${pending} pending assets, incomplete bursts or Live Photos: ${hasIncompleteWork} — starting upload`,
      );
      await dispatch(runUploadThunk()).unwrap();
    } else {
      await refreshNotUploadedCounts(dispatch);
      await refreshDeviceStorageBlockedCount(dispatch);
      logger.info('[ForceRefresh] Discovery complete — no pending assets');
    }
    logger.info('[ForceRefresh] Done');
  },
);

export const runBackupCycleThunk = createAsyncThunk<void, void, { state: RootState }>(
  'photos/runBackupCycle',
  async (_, { getState, dispatch }) => {
    if (!appService.isPhotosEnabled) {
      return;
    }

    const { syncStatus } = getState().photos;
    if (syncStatus === 'scanning' || syncStatus === 'uploading' || syncStatus === 'pausing') {
      return;
    }

    if (!hasPhotosFeatureAccess(getState())) {
      if (getState().photos.enabled) {
        await dispatch(disableBackupThunk());
        dispatch(photosSlice.actions.setDisabledReason('plan-restricted'));
      }
      return;
    }

    await dispatch(checkPermissionRevocationThunk());
    const { enabled, permissionStatus } = getState().photos;
    if (!enabled || !isPermissionActive(permissionStatus)) {
      return;
    }
    await dispatch(initDeviceIdThunk());
    await dispatch(restoreLocalDbFromManifestThunk());

    dispatch(runFullCloudHistorySyncThunk());

    await releaseDeviceStorageBlocksIfSpaceWasFreed(getState().photos, dispatch);
    await dispatch(runDiscoveryThunk());
    await refreshNotUploadedCounts(dispatch);

    const { isPaused, pendingBackupAssets } = getState().photos;

    if (isPaused) {
      // Discovery sets syncStatus to 'idle'; restore 'paused' so the UI shows the play button.
      dispatch(photosSlice.actions.setSyncStatus('paused'));
      // Persist the updated pendingBackupAssets so the count survives the next app restart.
      await persistPhotosSettings(getState().photos);
      return;
    }

    if (pendingBackupAssets > 0 || (await hasIncompleteBackupWork())) {
      await dispatch(runUploadThunk());
    } else {
      await refreshDeviceStorageBlockedCount(dispatch);
    }
  },
);

export const pauseBackupThunk = createAsyncThunk<void, void, { state: RootState }>(
  'photos/pauseBackup',
  async (_, { getState, dispatch }) => {
    const state = getState().photos;
    dispatch(photosSlice.actions.setIsPaused(true));
    dispatch(photosSlice.actions.setSyncStatus('pausing'));
    await persistPhotosSettings({ ...state, isPaused: true });
    PhotoUploadQueue.abortAll();
  },
);

export const resumeBackupThunk = createAsyncThunk<void, void, { state: RootState }>(
  'photos/resumeBackup',
  async (_, { getState, dispatch }) => {
    const state = getState().photos;
    dispatch(photosSlice.actions.setIsPaused(false));
    dispatch(photosSlice.actions.setSyncStatus('idle'));
    await persistPhotosSettings({ ...state, isPaused: false });
    await retryDeviceStorageBlocks(dispatch);
    dispatch(runBackupCycleThunk());
  },
);

export const setNetworkConditionThunk = createAsyncThunk<void, PhotoNetworkCondition, { state: RootState }>(
  'photos/setNetworkCondition',
  async (value, { getState, dispatch }) => {
    const state = getState().photos;
    dispatch(photosSlice.actions.setNetworkCondition(value));
    await persistPhotosSettings({ ...state, networkCondition: value });
    if (value === 'wifi-only' && state.syncStatus === 'uploading') {
      const networkState = await networkMonitorService.getNetworkStateAsync();
      if (networkState.type !== NetworkStateType.WIFI) {
        dispatch(photosSlice.actions.setSyncStatus('paused-no-wifi'));
        PhotoUploadQueue.abortAll();
      }
    }
  },
);

export const setICloudDownloadEnabledThunk = createAsyncThunk<void, boolean, { state: RootState }>(
  'photos/setICloudDownloadEnabled',
  async (isICloudDownloadEnabled, { getState, dispatch }) => {
    dispatch(photosSlice.actions.setICloudDownloadEnabled(isICloudDownloadEnabled));
    await persistPhotosSettings(getState().photos);
    if (!isICloudDownloadEnabled) {
      await photosLocalDB.clearUploadBlocks('device_storage');
      dispatch(photosSlice.actions.setDeviceStorageBlockedAssetCount(0));
      dispatch(photosSlice.actions.resetSessionBlockedAssets());
      return;
    }
    await photosLocalDB.clearUploadBlocks('icloud_only');
    await PhotoUploadQueue.waitForCycleEnd();
    dispatch(photosSlice.actions.resetSessionBlockedAssets());
    dispatch(runBackupCycleThunk());
  },
);

export const dismissICloudOnlyBannerThunk = createAsyncThunk<void, void, { state: RootState }>(
  'photos/dismissICloudOnlyBanner',
  async (_, { getState, dispatch }) => {
    dispatch(photosSlice.actions.dismissICloudOnlyBanner({ dismissedAt: Date.now() }));
    await persistPhotosSettings(getState().photos);
  },
);

export const photosSlice = createSlice({
  name: 'photos',
  initialState,
  reducers: {
    resetState(state) {
      Object.assign(state, initialState);
    },
    setEnabled: (state, action: PayloadAction<boolean>) => {
      state.enabled = action.payload;
    },
    setNetworkCondition: (state, action: PayloadAction<PhotoNetworkCondition>) => {
      state.networkCondition = action.payload;
    },
    setICloudDownloadEnabled: (state, action: PayloadAction<boolean>) => {
      state.isICloudDownloadEnabled = action.payload;
    },
    setPermissionStatus: (state, action: PayloadAction<PhotoPermissionStatus>) => {
      state.permissionStatus = action.payload;
    },
    setState: (state, action: PayloadAction<Partial<PhotosState>>) => {
      return { ...state, ...action.payload };
    },
    setSyncStatus: (state, action: PayloadAction<PhotoSyncStatus>) => {
      state.syncStatus = action.payload;
    },
    setIsPaused: (state, action: PayloadAction<boolean>) => {
      state.isPaused = action.payload;
    },
    setDeviceId: (state, action: PayloadAction<string>) => {
      state.deviceId = action.payload;
    },
    setPhotosBucket: (state, action: PayloadAction<string>) => {
      state.photosBucket = action.payload;
    },
    setDiscoveryResult: (state, action: PayloadAction<{ pendingBackupAssets: number; totalScannedAssets: number }>) => {
      state.pendingBackupAssets = action.payload.pendingBackupAssets;
      state.totalScannedAssets = action.payload.totalScannedAssets;
    },
    addUploadingAssetId: (state, action: PayloadAction<string>) => {
      if (!state.uploadingAssetIds.includes(action.payload)) {
        state.uploadingAssetIds.push(action.payload);
      }
    },
    removeUploadingAssetId: (state, action: PayloadAction<string>) => {
      state.uploadingAssetIds = state.uploadingAssetIds.filter((id) => id !== action.payload);
      delete state.uploadProgressById[action.payload];
      delete state.burstUploadProgressById[action.payload];
    },
    setAssetUploadProgress: (state, action: PayloadAction<{ assetId: string; progress: number }>) => {
      state.uploadProgressById[action.payload.assetId] = action.payload.progress;
    },
    markAssetUploadCompleted: (state, action: PayloadAction<string>) => {
      if (!state.sessionCompletedAssetIds.includes(action.payload)) {
        state.sessionCompletedAssetIds.push(action.payload);
      }
    },
    setBurstUploadTotal: (state, action: PayloadAction<{ assetId: string; total: number }>) => {
      state.burstUploadProgressById[action.payload.assetId] = { uploaded: 0, total: action.payload.total };
    },
    incrementBurstMemberUploaded: (state, action: PayloadAction<{ assetId: string }>) => {
      const entry = state.burstUploadProgressById[action.payload.assetId];
      if (entry) {
        entry.uploaded += 1;
      }
    },
    clearUploadProgress: (state) => {
      state.uploadProgressById = {};
      state.burstUploadProgressById = {};
      state.sessionCompletedAssetIds = [];
    },
    incrementTotalAssetsUploaded: (state) => {
      state.totalAssetsUploaded += 1;
    },
    setSessionUploadTotalAssets: (state, action: PayloadAction<number>) => {
      state.sessionTotalAssets = action.payload;
      state.sessionUploadedAssets = 0;
      state.sessionBlockedAssets = 0;
    },
    addSessionBlockedAssets: (state, action: PayloadAction<number>) => {
      state.sessionBlockedAssets += action.payload;
    },
    resetSessionBlockedAssets: (state) => {
      state.sessionBlockedAssets = 0;
    },
    incrementSessionUploadedAssets: (state) => {
      state.sessionUploadedAssets += 1;
    },
    incrementCloudFetchRevision: (state) => {
      state.cloudFetchRevision += 1;
    },
    setIsFetchingCloudHistory: (state, action: PayloadAction<boolean>) => {
      state.isFetchingCloudHistory = action.payload;
    },
    setDisabledReason: (state, action: PayloadAction<PhotosDisabledReason>) => {
      state.disabledReason = action.payload;
    },
    setAssetUploadErroredCount: (state, action: PayloadAction<number>) => {
      state.assetUploadErroredCount = action.payload;
    },
    setICloudOnlyAssetCount: (state, action: PayloadAction<number>) => {
      state.iCloudOnlyAssetCount = action.payload;
    },
    dismissICloudOnlyBanner: (state, action: PayloadAction<{ dismissedAt: number }>) => {
      state.isICloudOnlyBannerDismissedInSession = true;
      state.iCloudOnlyBannerDismissal = {
        dismissedAt: action.payload.dismissedAt,
        assetCount: state.iCloudOnlyAssetCount,
      };
    },
    setDeviceStorageBlockedAssetCount: (state, action: PayloadAction<number>) => {
      state.deviceStorageBlockedAssetCount = action.payload;
    },
    setIsDeviceStorageBannerDismissed: (state, action: PayloadAction<boolean>) => {
      state.isDeviceStorageBannerDismissed = action.payload;
    },
    setFreeSpaceWhenStorageFull: (state, action: PayloadAction<number | null>) => {
      state.freeSpaceWhenStorageFull = action.payload;
    },
    pauseForQuotaExceeded: (state) => {
      state.syncStatus = 'paused';
      state.disabledReason = 'quota-exceeded';
    },
  },
});

export const photosActions = photosSlice.actions;

const SIGN_OUT_DRAIN_TIMEOUT_MS = 2 * 60 * 1000;

export const signOutThunk = createAsyncThunk<void, void, { state: RootState }>(
  'photos/signOut',
  async (_, { getState, dispatch }) => {
    PhotoUploadQueue.abortAll();
    dispatch(photosSlice.actions.setEnabled(false));
    logger.info('[Manifest] signOutThunk — draining any in-flight upload cycle before wiping local state');
    await PhotoUploadQueue.waitForCycleEnd(SIGN_OUT_DRAIN_TIMEOUT_MS);

    const { deviceId, photosBucket } = getState().photos;
    if (deviceId && photosBucket) {
      await photoSyncManifestService.uploadManifest(deviceId, photosBucket).catch(errorService.reportError);
    }

    photosLocalDB.close();
    photosDeviceService.resetDeviceListState();

    await Promise.all([photosLocalDB.reset(), photosLocalDB.resetCloudAssets()]).catch(errorService.reportError);
    dispatch(photosActions.resetState());
  },
);

export default photosSlice.reducer;
