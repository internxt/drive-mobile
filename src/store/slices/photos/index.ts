import { AxiosResponseError } from '@internxt/sdk/dist/shared/types/errors';
import { createAsyncThunk, createSlice, PayloadAction } from '@reduxjs/toolkit';
import appService from 'src/services/AppService';
import asyncStorageService from 'src/services/AsyncStorageService';
import errorService from 'src/services/ErrorService';
import { networkMonitorService, NetworkStateType } from 'src/services/NetworkMonitorService';
import { HTTP_PAYMENT_REQUIRED } from 'src/services/common/httpStatusCodes';
import { retryWithBackoff } from 'src/services/common/retryWithBackoff';
import { areSetsEqual } from 'src/helpers/sets';
import { PhotoAssetScanner } from 'src/services/photos/PhotoAssetScanner';
import { canListAlbums, photoBackupAlbums } from 'src/services/photos/PhotoBackupAlbums';
import { photoCloudBrowser } from 'src/services/photos/PhotoCloudBrowser';
import { PhotoDeduplicator } from 'src/services/photos/PhotoDeduplicator';
import { PhotoDeviceManager } from 'src/services/photos/PhotoDeviceId';
import { photoSyncManifestService } from 'src/services/photos/PhotoSyncManifestService';
import { PhotoUploadQueue } from 'src/services/photos/PhotoUploadQueue';
import { PhotosDatabaseClosedError, PhotosLocalDbNotReadyError } from 'src/services/photos/errors';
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
import { evaluateNetworkPause, hasIncompleteBackupWork, runUploadThunk } from './thunks/upload';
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

export interface PhotosState {
  enabled: boolean;
  networkCondition: PhotoNetworkCondition;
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
  cloudFetchRevision: number;
  isFetchingCloudHistory: boolean;
  disabledReason: PhotosDisabledReason;
  assetUploadErroredCount: number;
  /** Albums included in the automatic backup; `null` means all of them. */
  selectedAlbumIds: string[] | null;
}

const initialState: PhotosState = {
  enabled: false,
  networkCondition: 'wifi-only',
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
  cloudFetchRevision: 0,
  isFetchingCloudHistory: false,
  disabledReason: null,
  assetUploadErroredCount: 0,
  selectedAlbumIds: null,
};

const persistPhotosSettings = async (state: PhotosState): Promise<void> => {
  const {
    enabled,
    networkCondition,
    permissionStatus,
    isPaused,
    deviceId,
    photosBucket,
    totalAssetsUploaded,
    pendingBackupAssets,
    selectedAlbumIds,
  } = state;
  await asyncStorageService.saveItem(
    AsyncStorageKey.PhotosSettings,
    JSON.stringify({
      enabled,
      networkCondition,
      permissionStatus,
      isPaused,
      deviceId,
      photosBucket,
      totalAssetsUploaded,
      pendingBackupAssets,
      selectedAlbumIds,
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
    const persistedState = await asyncStorageService.getItem(AsyncStorageKey.PhotosSettings);

    if (persistedState) {
      try {
        const parsed = JSON.parse(persistedState) as Partial<PhotosState>;
        const {
          enabled,
          networkCondition,
          permissionStatus,
          isPaused,
          deviceId,
          photosBucket,
          totalAssetsUploaded,
          pendingBackupAssets,
          selectedAlbumIds,
        } = parsed;
        const stable = {
          enabled,
          networkCondition,
          permissionStatus,
          isPaused,
          deviceId,
          photosBucket,
          totalAssetsUploaded,
          pendingBackupAssets,
          selectedAlbumIds,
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

const DEVICE_FOLDER_RETRY_DELAYS_MS = [1000, 2000];

const hasDeviceFolder = ({ deviceId, photosBucket }: PhotosState): boolean => !!deviceId && !!photosBucket;

const isPaymentRequiredError = (error: unknown): boolean =>
  error instanceof AxiosResponseError && error.status === HTTP_PAYMENT_REQUIRED;

export const initDeviceIdThunk = createAsyncThunk<string, void, { state: RootState }>(
  'photos/initDeviceId',
  async (_, { getState, dispatch }) => {
    try {
      const { deviceId, bucket } = await retryWithBackoff(() => PhotoDeviceManager.ensureDeviceFolder(), {
        delaysMs: hasDeviceFolder(getState().photos) ? [] : DEVICE_FOLDER_RETRY_DELAYS_MS,
        shouldRetry: (error) => !isPaymentRequiredError(error),
        context: '[Photos] Resolving the device folder',
      });
      dispatch(photosSlice.actions.setDeviceId(deviceId));
      dispatch(photosSlice.actions.setPhotosBucket(bucket));
      await persistPhotosSettings(getState().photos);
      return deviceId;
    } catch (err) {
      logger.error('[Photos] Could not resolve the device folder', { error: err });
      if (isPaymentRequiredError(err)) {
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

/**
 * Resolves the device folder and restores the local database from its manifest when it is empty.
 * Returns false when there is no folder to upload to, or when the manifest could not be read because
 * of the network. In both cases, without a usable network, the backup is left paused until it is back.
 */
const prepareLocalDbThunk = createAsyncThunk<boolean, void, { state: RootState }>(
  'photos/prepareLocalDb',
  async (_, { getState, dispatch }) => {
    await dispatch(initDeviceIdThunk());
    const restoreAction = await dispatch(restoreLocalDbFromManifestThunk());

    const isFolderReady = hasDeviceFolder(getState().photos);
    if (isFolderReady && !restoreLocalDbFromManifestThunk.rejected.match(restoreAction)) {
      return true;
    }

    const networkState = await networkMonitorService.getNetworkStateAsync();
    const { enabled, isPaused, networkCondition, syncStatus } = getState().photos;
    const networkPauseStatus = evaluateNetworkPause(networkState, networkCondition);
    const isWaitingForNetwork = syncStatus === 'paused-no-wifi' || syncStatus === 'paused-no-connection';
    if (networkPauseStatus && enabled && !isPaused) {
      dispatch(photosSlice.actions.setSyncStatus(networkPauseStatus));
    } else if (!networkPauseStatus && isWaitingForNetwork) {
      dispatch(photosSlice.actions.setSyncStatus('idle'));
    }
    return isFolderReady && networkPauseStatus === null;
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
      const { selectedAlbumIds: savedAlbumIds, permissionStatus } = getState().photos;
      const selectedAlbumIds = canListAlbums(permissionStatus) ? savedAlbumIds : null;
      const assetsToBackUp = await photoBackupAlbums.filterAssetsInSelectedAlbums(scannedAssets, selectedAlbumIds);
      if (selectedAlbumIds !== null) {
        const removedCount = await photosLocalDB.removePendingAssetsExcept(
          new Set(assetsToBackUp.map((asset) => asset.id)),
        );
        logger.info(`[Discovery] Removed ${removedCount} pending assets outside the selected albums`);
      }
      const { newAssets, editedAssets } = await PhotoDeduplicator.getAssetsToSync(assetsToBackUp);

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

/** Runs the discovery and refreshes the failed uploads count, again if the selected albums change meanwhile. */
const discoverSelectedAlbumsThunk = createAsyncThunk<void, void, { state: RootState }>(
  'photos/discoverSelectedAlbums',
  async (_, { getState, dispatch }) => {
    let scannedAlbumIds: string[] | null;
    do {
      scannedAlbumIds = getState().photos.selectedAlbumIds;
      await dispatch(runDiscoveryThunk());
      dispatch(photosSlice.actions.setAssetUploadErroredCount(await photosLocalDB.getAssetUploadErroredCount()));
    } while (getState().photos.selectedAlbumIds !== scannedAlbumIds);
  },
);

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
    const isLocalDbReady = await dispatch(prepareLocalDbThunk()).unwrap();
    dispatch(runFullCloudHistorySyncThunk({ force: true }));

    if (!isLocalDbReady) {
      throw new PhotosLocalDbNotReadyError();
    }

    await photosLocalDB.resetErrorsToPending();
    await photosLocalDB.resetPairedVideoAttempts();
    dispatch(photosSlice.actions.setAssetUploadErroredCount(await photosLocalDB.getAssetUploadErroredCount()));
    await dispatch(discoverSelectedAlbumsThunk()).unwrap();
    const pending = getState().photos.pendingBackupAssets;
    const hasIncompleteWork = await hasIncompleteBackupWork();
    if (pending > 0 || hasIncompleteWork) {
      logger.info(
        `[ForceRefresh] Discovery found ${pending} pending assets, incomplete bursts or Live Photos: ${hasIncompleteWork} — starting upload`,
      );
      await dispatch(runUploadThunk()).unwrap();
    } else {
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
    const isLocalDbReady = await dispatch(prepareLocalDbThunk()).unwrap();

    dispatch(runFullCloudHistorySyncThunk());

    if (!isLocalDbReady) {
      logger.warn('[Photos] Backup cycle stopped: the local database is not ready yet');
      return;
    }

    await dispatch(discoverSelectedAlbumsThunk());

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

export const setSelectedAlbumsThunk = createAsyncThunk<void, string[] | null, { state: RootState }>(
  'photos/setSelectedAlbums',
  async (albumIds, { getState, dispatch }) => {
    const { selectedAlbumIds: previousAlbumIds, enabled } = getState().photos;
    const isSelectionUnchanged =
      albumIds === null || previousAlbumIds === null
        ? albumIds === previousAlbumIds
        : areSetsEqual(new Set(albumIds), new Set(previousAlbumIds));
    if (isSelectionUnchanged) {
      return;
    }
    dispatch(photosSlice.actions.setState({ selectedAlbumIds: albumIds }));
    await persistPhotosSettings(getState().photos);
    if (enabled) {
      if (PhotoUploadQueue.isCycleRunning()) {
        PhotoUploadQueue.abortAll();
        await PhotoUploadQueue.waitForCycleEnd();
      }
      dispatch(runBackupCycleThunk());
    }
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
