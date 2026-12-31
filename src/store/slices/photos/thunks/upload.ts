import { AnyAction, createAsyncThunk, ThunkDispatch } from '@reduxjs/toolkit';
import * as MediaLibrary from 'expo-media-library/legacy';
import { throttle } from 'lodash';
import { Platform } from 'react-native';
import { AbortError } from 'src/network/errors';
import { networkMonitorService, NetworkState, NetworkStateType } from 'src/services/NetworkMonitorService';
import { HTTP_QUOTA_EXCEEDED } from 'src/services/common/httpStatusCodes';
import { PhotoAssetScanner } from 'src/services/photos/PhotoAssetScanner';
import { photoCloudBrowser } from 'src/services/photos/PhotoCloudBrowser';
import { photoSyncManifestService } from 'src/services/photos/PhotoSyncManifestService';
import fileSystemService from 'src/services/FileSystemService';
import { AssetOnlyInICloudError, DeviceStorageFullError } from 'src/services/photos/errors';
import { isBlockReasonCurrent } from 'src/services/photos/nativeExportErrors';
import { AssetUploadJob, PhotoUploadQueue } from 'src/services/photos/PhotoUploadQueue';
import { PhotoAssetFetchService } from 'src/services/photos/PhotoAssetFetchService';
import {
  PhotoUploadEvent,
  PhotoUploadResult,
  uploadCurrentPairedVideo,
  uploadSingleFile,
} from 'src/services/photos/PhotoUploadService';
import { retryIncompleteBursts } from 'src/services/photos/burst/BurstUploadHandler';
import { retryIncompleteLivePhotos } from 'src/services/photos/livePhoto/LivePhotoUploadHandler';
import {
  AssetSyncStatus,
  photosLocalDB,
  SyncedUploadRefs,
  UploadBlockReason,
} from 'src/services/photos/database/photosLocalDB';
import { isPermissionActive } from 'src/services/photos/photoPermissionService';
import { logger } from '../../../../services/common';
import { RootState } from '../../../index';
import { storageSelectors } from '../../storage';
import type { PhotoNetworkCondition } from '../index';
import { photosSlice, runBackupCycleThunk } from '../index';

type NetworkPauseStatus = 'paused-no-connection' | 'paused-no-wifi' | null;

const PROGRESS_STEP = 0.02;
const REPRESENTATIVE_ASSET_COUNT = 1;
const BLOCKED_COUNT_UPDATE_INTERVAL_MS = 500;

export const evaluateNetworkPause = (
  state: NetworkState,
  networkCondition: PhotoNetworkCondition,
): NetworkPauseStatus => {
  const hasConnection = state.isConnected !== false && state.type !== NetworkStateType.NONE;
  if (!hasConnection) {
    return 'paused-no-connection';
  }
  if (networkCondition === 'wifi-only' && state.type !== NetworkStateType.WIFI) {
    return 'paused-no-wifi';
  }
  return null;
};

const buildUploadJobs = (
  pendingAssets: Array<{
    assetId: string;
    status: AssetSyncStatus;
    remoteFileId: string | null;
    pairedVideoRemoteFileId: string | null;
  }>,
  assetById: Map<string, MediaLibrary.Asset>,
): AssetUploadJob[] =>
  pendingAssets.flatMap((dbAsset) => {
    const asset = assetById.get(dbAsset.assetId);
    if (!asset) {
      return [];
    }
    // TODO: this is temporary, maybe we should store the hash of the content in the servers
    // to detect edits reliably and avoid re-uploads of edited assets unchanged in content.
    if (dbAsset.status === 'pending_edit' && !dbAsset.remoteFileId) {
      throw new Error(
        `[Upload] Asset ${dbAsset.assetId} is pending_edit but has no remote_file_id — DB may be corrupted`,
      );
    }
    if (!dbAsset.remoteFileId) {
      return [{ asset }];
    }
    return [
      {
        asset,
        existingRemoteFileId: dbAsset.remoteFileId,
        existingPairedVideoRemoteFileId: dbAsset.pairedVideoRemoteFileId ?? undefined,
      },
    ];
  });

/** Deletes the cached copies of the video the Live Photo had before the upload, if any. */
const evictPreviousPairedVideo = async (previousPairedVideoUuid: string | null): Promise<void> => {
  if (previousPairedVideoUuid) {
    await PhotoAssetFetchService.evictCachedPairedVideo(previousPairedVideoUuid).catch((err) =>
      logger.warn(`[Upload] Failed to delete the cached copies of ${previousPairedVideoUuid}: ${err}`),
    );
  }
};

export const completeSyncForAsset = async (
  assetId: string,
  result: PhotoUploadResult,
  modificationTime: number,
  deviceId: string | null,
): Promise<void> => {
  const status = result.burst ? null : await photosLocalDB.getStatus(assetId);

  // Undefined fields here keep their existing asset_sync value only while the remote file is the
  // same; when it changes, they are cleared (keepForSameRemoteFile in markSynced*'s SQL).
  const uploadRefs: SyncedUploadRefs = {
    thumbnailBucketId: result.thumbnail?.bucketId,
    thumbnailBucketFile: result.thumbnail?.bucketFile,
    thumbnailType: result.thumbnail?.type,
    contentFileId: result.contentFileId,
    bucket: result.bucketId,
    folderUuid: result.folderUuid,
  };

  if (result.burst) {
    await photosLocalDB.markSyncedBurst(
      assetId,
      result.photoUuid,
      modificationTime,
      result.burst.burstId,
      result.burst.memberUuids,
      result.burst.memberUuids.length,
      uploadRefs,
    );
  } else if (status?.isBurst) {
    // BURST: representative detected in discovery (is_burst=1) but exportBurstMembers returned 0
    // members — most likely limited photo access ("Selected Photos"). Mark synced with
    // memberCount=null so the retry pass re-attempts member export on the next upload cycle.
    await photosLocalDB.markSyncedBurst(assetId, result.photoUuid, modificationTime, assetId, [], null, uploadRefs);
  } else if (result.pairedVideoUuid !== undefined) {
    await photosLocalDB.markSyncedLivePhoto(
      assetId,
      result.photoUuid,
      modificationTime,
      result.pairedVideoUuid,
      'synced',
      uploadRefs,
    );
    if (status?.pairedVideoRemoteFileId) {
      await evictPreviousPairedVideo(status.pairedVideoRemoteFileId);
    }
  } else if (status?.isLivePhoto) {
    const isSameDriveEntry = status.remoteFileId === result.photoUuid;
    const keptPairedVideoRemoteFileId = isSameDriveEntry ? status.pairedVideoRemoteFileId : null;
    await photosLocalDB.markSyncedLivePhoto(
      assetId,
      result.photoUuid,
      modificationTime,
      keptPairedVideoRemoteFileId,
      keptPairedVideoRemoteFileId ? 'outdated' : 'error',
      uploadRefs,
    );
  } else {
    await photosLocalDB.markSynced(assetId, result.photoUuid, modificationTime, uploadRefs);
  }

  // Always runs, regardless of which branch above wrote asset_sync — see recordSyncedAsset's
  // docstring for why this replaced threading cloud-index data through every upload path.
  await photoCloudBrowser
    .recordSyncedAsset(assetId, deviceId)
    .catch((err) => logger.warn(`[Upload] Failed to record cloud_asset entry for ${assetId}: ${err}`));
};

/** Whether some iOS burst is missing its members or some Live Photo is missing its current video. */
export const hasIncompleteBackupWork = async (): Promise<boolean> => {
  if (Platform.OS !== 'ios') {
    return false;
  }
  const incompleteBursts = await photosLocalDB.getIncompleteBurstAssets();
  const incompleteLivePhotos = await photosLocalDB.getIncompleteLivePhotos();
  return incompleteBursts.length > 0 || incompleteLivePhotos.length > 0;
};

const hasRemainingAssets = async (): Promise<boolean> => {
  const remainingPending = await photosLocalDB.getPendingAssets();
  return remainingPending.length > 0 || (await hasIncompleteBackupWork());
};

const isQuotaExceededError = (error: Error): boolean => (error as { status?: number })?.status === HTTP_QUOTA_EXCEEDED;

const isAbortSignalError = (error: Error): boolean => error.name === AbortError.errorName;

type UploadThunkDispatch = ThunkDispatch<RootState, unknown, AnyAction>;

/** Updates how many assets failed to upload and how many are on hold because they are only in iCloud. */
export const refreshNotUploadedCounts = async (dispatch: UploadThunkDispatch): Promise<void> => {
  dispatch(photosSlice.actions.setAssetUploadErroredCount(await photosLocalDB.getAssetUploadErroredCount()));
  dispatch(photosSlice.actions.setICloudOnlyAssetCount(await photosLocalDB.getUploadBlockedCount('icloud_only')));
};

/** Updates how many assets are on hold because they don't fit in the device. */
export const refreshDeviceStorageBlockedCount = async (dispatch: UploadThunkDispatch): Promise<void> => {
  dispatch(
    photosSlice.actions.setDeviceStorageBlockedAssetCount(await photosLocalDB.getUploadBlockedCount('device_storage')),
  );
};

/**
 * Returns a function to call with each asset put on hold. The first time one doesn't fit in the device, it shows the
 * banner, even if it was closed, and records the free space at that moment.
 */
const createUploadBlockReporter = (dispatch: UploadThunkDispatch) => {
  let isStorageFullReported = false;
  return async (blockReason: UploadBlockReason): Promise<void> => {
    if (blockReason !== 'device_storage' || isStorageFullReported) {
      return;
    }
    isStorageFullReported = true;
    const freeSpace = await fileSystemService.getFreeSpace().catch((error) => {
      logger.warn(`[Upload] Failed to read the free space of the device: ${error}`);
      return null;
    });
    dispatch(photosSlice.actions.setFreeSpaceWhenStorageFull(freeSpace));
    dispatch(photosSlice.actions.setIsDeviceStorageBannerDismissed(false));
    await refreshDeviceStorageBlockedCount(dispatch);
  };
};

/** Counts the assets put on hold in a cycle, updating the store at most once per interval. */
const createBlockedAssetCounter = (dispatch: UploadThunkDispatch) => {
  let unreportedCount = 0;
  const reportCount = throttle(
    () => {
      dispatch(photosSlice.actions.addSessionBlockedAssets(unreportedCount));
      unreportedCount = 0;
    },
    BLOCKED_COUNT_UPDATE_INTERVAL_MS,
    { leading: false },
  );
  return {
    increment: () => {
      unreportedCount += 1;
      reportCount();
    },
    flush: reportCount.flush,
    cancel: reportCount.cancel,
  };
};

const finishAssetUpload = async (
  dispatch: UploadThunkDispatch,
  assetId: string,
  result: PhotoUploadResult,
  modificationTime: number,
  deviceId: string | null,
): Promise<void> => {
  await completeSyncForAsset(assetId, result, modificationTime, deviceId);
  dispatch(photosSlice.actions.removeUploadingAssetId(assetId));
  dispatch(photosSlice.actions.incrementTotalAssetsUploaded());
};

const finishAssetUploadInCycle = async (
  dispatch: UploadThunkDispatch,
  assetId: string,
  result: PhotoUploadResult,
  modificationTime: number,
  deviceId: string | null,
): Promise<void> => {
  await finishAssetUpload(dispatch, assetId, result, modificationTime, deviceId);
  dispatch(photosSlice.actions.markAssetUploadCompleted(assetId));
};

const getUploadBlockReason = (error: Error): UploadBlockReason | null => {
  if (error instanceof AssetOnlyInICloudError) {
    return 'icloud_only';
  }
  return error instanceof DeviceStorageFullError ? 'device_storage' : null;
};

type AssetErrorOutcome = 'quota' | 'aborted' | 'blocked' | 'failed';

const handleAssetUploadError = async (
  dispatch: UploadThunkDispatch,
  assetId: string,
  error: Error,
  isICloudDownloadEnabled: boolean,
  reportUploadBlock: (blockReason: UploadBlockReason) => Promise<void>,
): Promise<AssetErrorOutcome> => {
  dispatch(photosSlice.actions.removeUploadingAssetId(assetId));
  if (isQuotaExceededError(error)) {
    dispatch(photosSlice.actions.pauseForQuotaExceeded());
    return 'quota';
  }
  if (isAbortSignalError(error)) {
    logger.info(`[Upload] Asset ${assetId} aborted (pause or wifi loss)`);
    return 'aborted';
  }
  const blockReason = getUploadBlockReason(error);
  if (blockReason) {
    // The setting changed while this asset was being read: left pending so the next cycle applies the new one.
    if (isBlockReasonCurrent(blockReason, isICloudDownloadEnabled)) {
      await photosLocalDB.markUploadBlocked(assetId, blockReason);
      await reportUploadBlock(blockReason);
    }
    return 'blocked';
  }
  logger.error(`[Upload] Asset ${assetId} failed: ${error?.message ?? String(error)}`);
  await photosLocalDB.markError(assetId, error.message);
  return 'failed';
};

export const runUploadThunk = createAsyncThunk<void, { bypassEnabled?: boolean } | void, { state: RootState }>(
  'photos/runUpload',
  async (args, { getState, dispatch }) => {
    const bypassEnabled = args?.bypassEnabled ?? false;
    const { enabled, permissionStatus, deviceId, photosBucket, isPaused, networkCondition } = getState().photos;
    if (
      (!enabled && !bypassEnabled) ||
      !isPermissionActive(permissionStatus) ||
      !deviceId ||
      !photosBucket ||
      isPaused
    ) {
      return;
    }
    if (PhotoUploadQueue.isCycleRunning()) {
      logger.info('[Upload] Skipped — an upload cycle is already running');
      dispatch(photosSlice.actions.setSyncStatus('uploading'));
      return;
    }

    const uploadCycleAbortSignal = PhotoUploadQueue.beginCycle();
    const blockedAssetCounter = createBlockedAssetCounter(dispatch);
    const unsubscribeNetworkMonitor = networkMonitorService.subscribe((state) => {
      const pauseStatusSub = evaluateNetworkPause(state, networkCondition);
      if (pauseStatusSub) {
        dispatch(photosSlice.actions.setSyncStatus(pauseStatusSub));
        PhotoUploadQueue.abortAll();
      }
    });

    try {
      const initialNetworkState = await networkMonitorService.getNetworkStateAsync();
      const pauseStatus = evaluateNetworkPause(initialNetworkState, networkCondition);
      if (pauseStatus) {
        dispatch(photosSlice.actions.setSyncStatus(pauseStatus));
        return;
      }
      const isIOS = Platform.OS === 'ios';
      const availableStorage = storageSelectors.availableStorage(getState());
      if (availableStorage <= 0) {
        dispatch(photosSlice.actions.pauseForQuotaExceeded());
        return;
      }
      dispatch(photosSlice.actions.setDisabledReason(null));

      const reportUploadBlock = createUploadBlockReporter(dispatch);
      const reportUploadBlockInCycle = async (blockReason: UploadBlockReason): Promise<void> => {
        blockedAssetCounter.increment();
        await reportUploadBlock(blockReason);
      };
      const localDBPendingAssets = await photosLocalDB.getPendingAssets();

      // Bursts trusted enough to suppress the representative's progress below (else the bar fills
      // to 100% then drops). Untrusted when access is 'limited' and there's no prior member count.
      const knownBurstAssetIds = new Set(
        localDBPendingAssets
          .filter((asset) => asset.isBurst && (asset.burstMemberCount != null || permissionStatus !== 'limited'))
          .map((asset) => asset.assetId),
      );
      const incompleteBurstAssets = isIOS ? await photosLocalDB.getIncompleteBurstAssets() : [];
      const incompleteLivePhotos = isIOS ? await photosLocalDB.getIncompleteLivePhotos() : [];
      logger.info(
        `[Upload] pending=${localDBPendingAssets.length} incompleteBursts=${incompleteBurstAssets.length} ` +
          `incompleteLivePhotos=${incompleteLivePhotos.length}`,
      );
      if (
        localDBPendingAssets.length === 0 &&
        incompleteBurstAssets.length === 0 &&
        incompleteLivePhotos.length === 0
      ) {
        dispatch(photosSlice.actions.setSyncStatus('synced'));
        return;
      }

      const pendingAssetIds = localDBPendingAssets.map((asset) => asset.assetId);
      const resolvedAssets = await PhotoAssetScanner.getAssetsByIds(pendingAssetIds);
      const assetById = new Map(resolvedAssets.map((a) => [a.id, a]));

      const uploadAssetJobs = buildUploadJobs(localDBPendingAssets, assetById);

      dispatch(photosSlice.actions.setSyncStatus('uploading'));
      dispatch(
        photosSlice.actions.setSessionUploadTotalAssets(
          uploadAssetJobs.length + incompleteBurstAssets.length + incompleteLivePhotos.length,
        ),
      );

      const applyBurstEvent = (assetId: string, event: PhotoUploadEvent) => {
        switch (event.type) {
          case 'burst-member-total': {
            const totalFiles = event.total + REPRESENTATIVE_ASSET_COUNT;
            dispatch(photosSlice.actions.setBurstUploadTotal({ assetId, total: event.total }));
            dispatch(
              photosSlice.actions.setAssetUploadProgress({
                assetId,
                progress: REPRESENTATIVE_ASSET_COUNT / totalFiles,
              }),
            );
            break;
          }
          case 'burst-member-uploaded': {
            dispatch(photosSlice.actions.incrementBurstMemberUploaded({ assetId }));
            const burstProgress = getState().photos.burstUploadProgressById[assetId];
            if (burstProgress) {
              const uploadedFiles = burstProgress.uploaded + REPRESENTATIVE_ASSET_COUNT;
              const totalFiles = burstProgress.total + REPRESENTATIVE_ASSET_COUNT;
              dispatch(photosSlice.actions.setAssetUploadProgress({ assetId, progress: uploadedFiles / totalFiles }));
            }
            break;
          }
        }
      };

      // BURST: retry incomplete burst members before the main queue so the user sees the result
      // immediately (e.g. after granting full Photos access), without waiting for all pending assets.
      if (isIOS && !getState().photos.isPaused) {
        try {
          const completedBursts = await retryIncompleteBursts({
            deviceId,
            photosBucket,
            signal: uploadCycleAbortSignal,
            uploadMember: uploadSingleFile,
            onBurstEvent: applyBurstEvent,
            onBurstBlocked: reportUploadBlockInCycle,
            getShouldDownloadFromICloud: () => getState().photos.isICloudDownloadEnabled,
          });
          for (let i = 0; i < completedBursts; i++) {
            dispatch(photosSlice.actions.incrementSessionUploadedAssets());
            dispatch(photosSlice.actions.incrementTotalAssetsUploaded());
          }
        } catch (error) {
          logger.error('[Upload] Failed to retry the incomplete bursts', error);
        }
      }

      const lastDispatchedUploadProgressStep = new Map<string, number>();

      await PhotoUploadQueue.start(uploadAssetJobs, deviceId, photosBucket, {
        onAssetStart: (assetId) => {
          dispatch(photosSlice.actions.addUploadingAssetId(assetId));
        },
        onAssetProgress: (assetId, ratio) => {
          if (knownBurstAssetIds.has(assetId)) {
            return;
          }
          const progressStep = Math.floor(ratio / PROGRESS_STEP);
          if (lastDispatchedUploadProgressStep.get(assetId) === progressStep) {
            return;
          }
          lastDispatchedUploadProgressStep.set(assetId, progressStep);
          dispatch(photosSlice.actions.setAssetUploadProgress({ assetId, progress: ratio }));
        },
        onAssetDone: async (assetId, result, modificationTime) => {
          lastDispatchedUploadProgressStep.delete(assetId);
          await finishAssetUploadInCycle(dispatch, assetId, result, modificationTime, deviceId);
          dispatch(photosSlice.actions.incrementSessionUploadedAssets());
          photoSyncManifestService
            .maybeUploadManifest(deviceId, photosBucket)
            .catch((err) => logger.error('[Upload] Failed to checkpoint sync manifest', err));
        },
        onAssetEvent: applyBurstEvent,
        getShouldDownloadFromICloud: () => getState().photos.isICloudDownloadEnabled,
        onAssetError: async (assetId, error) => {
          lastDispatchedUploadProgressStep.delete(assetId);
          const errorOutcome = await handleAssetUploadError(
            dispatch,
            assetId,
            error,
            getState().photos.isICloudDownloadEnabled,
            reportUploadBlockInCycle,
          );
          if (errorOutcome === 'quota') {
            PhotoUploadQueue.abortAll();
          }
        },
      });

      const canRetryLivePhotos =
        incompleteLivePhotos.length > 0 &&
        !uploadCycleAbortSignal.aborted &&
        !getState().photos.isPaused &&
        getState().photos.disabledReason === null;
      if (canRetryLivePhotos) {
        try {
          const livePhotoRetryResult = await retryIncompleteLivePhotos({
            incompleteLivePhotos,
            deviceId,
            photosBucket,
            signal: uploadCycleAbortSignal,
            uploadPairedVideo: uploadCurrentPairedVideo,
            isQuotaExceededError,
            onLivePhotoBlocked: reportUploadBlockInCycle,
            getShouldDownloadFromICloud: () => getState().photos.isICloudDownloadEnabled,
            onPairedVideoUploaded: async ({ creationTime, previousPairedVideoUuid }) => {
              photoCloudBrowser.rerunMonthBackfillIfInFlight(deviceId, creationTime, 'after Live Photo video upload');
              await evictPreviousPairedVideo(previousPairedVideoUuid);
            },
          });
          for (let i = 0; i < livePhotoRetryResult.completedCount; i++) {
            dispatch(photosSlice.actions.incrementSessionUploadedAssets());
          }
          if (livePhotoRetryResult.isQuotaExceeded) {
            dispatch(photosSlice.actions.pauseForQuotaExceeded());
          }
        } catch (error) {
          logger.error('[Upload] Failed to retry the incomplete Live Photos', error);
        }
      }

      blockedAssetCounter.flush();
      const {
        isPaused: finalIsPaused,
        disabledReason: finalDisabledReason,
        syncStatus: finalSyncStatus,
        sessionUploadedAssets: finalSessionUploadedAssets,
      } = getState().photos;

      if (finalSyncStatus === 'paused-no-wifi' || finalSyncStatus === 'paused-no-connection') {
        return;
      }
      dispatch(photosSlice.actions.setSyncStatus(finalIsPaused || finalDisabledReason !== null ? 'paused' : 'synced'));
      dispatch(photosSlice.actions.clearUploadProgress());
      await refreshNotUploadedCounts(dispatch);
      if (!finalIsPaused && finalDisabledReason === null) {
        await refreshDeviceStorageBlockedCount(dispatch);
      }

      const hasUploadSomeAssets = finalSessionUploadedAssets > 0;
      if (hasUploadSomeAssets) {
        photoSyncManifestService
          .uploadManifest(deviceId, photosBucket)
          .catch((err) => logger.error('[Upload] Failed to upload sync manifest', err));
      }
      if (!finalIsPaused && finalDisabledReason === null && hasUploadSomeAssets && (await hasRemainingAssets())) {
        logger.info('[Upload] Work remains after this cycle — restarting');
        dispatch(runBackupCycleThunk());
      }
    } finally {
      blockedAssetCounter.cancel();
      unsubscribeNetworkMonitor();
      PhotoUploadQueue.endCycle();
    }
  },
);

/**
 * Uploads the given assets for the manual "Backup" action, independent of the automatic backup
 * cycle: not gated by `enabled`/`isPaused`/a running cycle, never marks the asset
 * `pending`, and skips session bookkeeping — so it can't be swallowed by a running cycle or
 * silently resume an entire backlog when backup is off. Not retried automatically if interrupted.
 */
export const uploadAssetsManuallyThunk = createAsyncThunk<
  void,
  { assetIds: string[]; signal: AbortSignal },
  { state: RootState }
>('photos/uploadAssetsNow', async ({ assetIds, signal }, { getState, dispatch }) => {
  if (assetIds.length === 0 || signal.aborted) {
    return;
  }

  const { permissionStatus, deviceId, photosBucket, networkCondition } = getState().photos;
  if (!isPermissionActive(permissionStatus) || !deviceId || !photosBucket) {
    throw new Error('[Upload] uploadAssetsNow — missing device/bucket/permission prerequisites');
  }

  const networkState = await networkMonitorService.getNetworkStateAsync();
  const pauseStatus = evaluateNetworkPause(networkState, networkCondition);
  if (pauseStatus) {
    throw new Error(`[Upload] uploadAssetsNow — blocked by network condition: ${pauseStatus}`);
  }

  const availableStorage = storageSelectors.availableStorage(getState());
  if (availableStorage <= 0) {
    dispatch(photosSlice.actions.pauseForQuotaExceeded());
    throw new Error('[Upload] uploadAssetsNow — storage quota exceeded');
  }

  const resolvedAssets = await PhotoAssetScanner.getAssetsByIds(assetIds);
  const assetById = new Map(resolvedAssets.map((a) => [a.id, a]));
  const jobs: AssetUploadJob[] = assetIds.flatMap((id) => {
    const asset = assetById.get(id);
    return asset ? [{ asset }] : [];
  });
  if (jobs.length === 0) {
    return;
  }

  let uploadError: Error | null = null;
  const reportUploadBlock = createUploadBlockReporter(dispatch);
  dispatch(photosSlice.actions.setIsDeviceStorageBannerDismissed(false));

  await PhotoUploadQueue.start(
    jobs,
    deviceId,
    photosBucket,
    {
      onAssetStart: (assetId) => {
        dispatch(photosSlice.actions.addUploadingAssetId(assetId));
      },
      onAssetProgress: (assetId, ratio) => {
        dispatch(photosSlice.actions.setAssetUploadProgress({ assetId, progress: ratio }));
      },
      onAssetDone: async (assetId, result, modificationTime) => {
        await finishAssetUpload(dispatch, assetId, result, modificationTime, deviceId);
      },
      onAssetError: async (assetId, error) => {
        const errorOutcome = await handleAssetUploadError(
          dispatch,
          assetId,
          error,
          getState().photos.isICloudDownloadEnabled,
          reportUploadBlock,
        );
        if (errorOutcome !== 'aborted') {
          uploadError ??= error;
        }
      },
    },
    signal,
  );
  await refreshNotUploadedCounts(dispatch);
  await refreshDeviceStorageBlockedCount(dispatch);

  if (uploadError) {
    throw uploadError;
  }
});
