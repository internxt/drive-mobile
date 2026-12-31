import { photoPermissionService } from '@internxt-mobile/services/photos/photoPermissionService';
import { configureStore } from '@reduxjs/toolkit';
import { AbortError } from 'src/network/errors';
import asyncStorageService from 'src/services/AsyncStorageService';
import { networkMonitorService, NetworkState, NetworkStateType } from 'src/services/NetworkMonitorService';
import { retryIncompleteBursts } from 'src/services/photos/burst/BurstUploadHandler';
import { retryIncompleteLivePhotos } from 'src/services/photos/livePhoto/LivePhotoUploadHandler';
import { PhotoAssetFetchService } from 'src/services/photos/PhotoAssetFetchService';
import { photosLocalDB } from 'src/services/photos/database/photosLocalDB';
import { PhotoAssetScanner } from 'src/services/photos/PhotoAssetScanner';
import { photoCloudBrowser } from 'src/services/photos/PhotoCloudBrowser';
import { PhotoDeduplicator } from 'src/services/photos/PhotoDeduplicator';
import { PhotoDeviceManager } from 'src/services/photos/PhotoDeviceId';
import { photoSyncManifestService } from 'src/services/photos/PhotoSyncManifestService';
import { PhotoUploadQueue } from 'src/services/photos/PhotoUploadQueue';
import { AppDispatch } from 'src/store';
import { storageSelectors } from 'src/store/slices/storage';
import photosReducer, {
  checkPermissionRevocationThunk,
  disableBackupThunk,
  enableBackupThunk,
  forceRefreshThunk,
  hydratePhotosStateThunk,
  initDeviceIdThunk,
  pauseBackupThunk,
  photosSlice,
  PhotosState,
  restoreLocalDbFromManifestThunk,
  resumeBackupThunk,
  runBackupCycleThunk,
  runDiscoveryThunk,
  runFullCloudHistorySyncThunk,
  runUploadThunk,
  dismissICloudOnlyBannerThunk,
  setICloudDownloadEnabledThunk,
  setNetworkConditionThunk,
  signOutThunk,
  uploadAssetsManuallyThunk,
} from './index';
import { hasPhotosFeatureAccess } from './selectors';
import fileSystemService from 'src/services/FileSystemService';
import { AssetOnlyInICloudError, DeviceStorageFullError } from 'src/services/photos/errors';
import { completeSyncForAsset } from './thunks/upload';

jest.mock('src/services/NetworkMonitorService', () => ({
  NetworkStateType: { WIFI: 'WIFI', CELLULAR: 'CELLULAR', NONE: 'NONE', UNKNOWN: 'UNKNOWN' },
  networkMonitorService: {
    subscribe: jest.fn().mockReturnValue(jest.fn()),
    getNetworkStateAsync: jest.fn().mockResolvedValue({ type: 'WIFI', isConnected: true, isInternetReachable: true }),
  },
}));

jest.mock('src/services/AsyncStorageService', () => ({
  __esModule: true,
  default: {
    saveItem: jest.fn().mockResolvedValue(undefined),
    getItem: jest.fn().mockResolvedValue(null),
  },
}));

jest.mock('@internxt-mobile/services/photos/photoPermissionService', () => ({
  isPermissionActive: (status: string) => status === 'granted' || status === 'limited',
  photoPermissionService: {
    getStatus: jest.fn(),
    requestPermission: jest.fn(),
  },
}));

jest.mock('src/services/photos/PhotoDeviceId', () => ({
  PhotoDeviceManager: {
    ensureDeviceFolder: jest.fn().mockResolvedValue({ deviceId: 'mock-device-id', plainName: 'Mock Device' }),
  },
}));

jest.mock('src/services/photos/PhotoAssetScanner', () => ({
  PhotoAssetScanner: {
    scanAll: jest.fn().mockResolvedValue([]),
    getAssetsByIds: jest.fn().mockResolvedValue([]),
  },
}));

jest.mock('src/services/photos/PhotoUploadQueue', () => ({
  PhotoUploadQueue: {
    start: jest.fn().mockResolvedValue(undefined),
    abortAll: jest.fn(),
    beginCycle: jest.fn(),
    endCycle: jest.fn(),
    isCycleRunning: jest.fn(),
    waitForCycleEnd: jest.fn(),
  },
}));

jest.mock('src/services/photos/burst/BurstUploadHandler', () => ({
  retryIncompleteBursts: jest.fn().mockResolvedValue(0),
}));

jest.mock('src/services/photos/livePhoto/LivePhotoUploadHandler', () => ({
  retryIncompleteLivePhotos: jest.fn().mockResolvedValue({ completedCount: 0, isQuotaExceeded: false }),
}));

jest.mock('src/services/photos/PhotoAssetFetchService', () => ({
  PhotoAssetFetchService: { evictCachedPairedVideo: jest.fn().mockResolvedValue(undefined) },
}));

jest.mock('src/services/photos/PhotoDeduplicator', () => ({
  PhotoDeduplicator: { getAssetsToSync: jest.fn().mockResolvedValue({ newAssets: [], editedAssets: [] }) },
}));

jest.mock('src/services/photos/PhotoCloudBrowser', () => ({
  photoCloudBrowser: {
    listDeviceFolders: jest.fn().mockResolvedValue({ devices: [], isFromNetwork: true }),
    syncAllHistory: jest.fn().mockResolvedValue(undefined),
    syncDeltaChanges: jest.fn().mockResolvedValue(undefined),
    cleanupOrphanedAssetSync: jest.fn().mockResolvedValue(0),
    recordSyncedAsset: jest.fn().mockResolvedValue(undefined),
    queueMonthBackfill: jest.fn(),
    rerunMonthBackfillIfInFlight: jest.fn(),
    subscribeToCloudIndexUpdates: jest.fn().mockReturnValue(jest.fn()),
  },
}));

jest.mock('src/store/slices/storage', () => ({
  storageSelectors: {
    availableStorage: jest.fn().mockReturnValue(1_000_000_000), // plenty of space by default
  },
}));

jest.mock('src/services/AppService', () => ({
  ...jest.requireActual('src/services/AppService'),
  __esModule: true,
  default: { isPhotosEnabled: true },
}));

jest.mock('./selectors', () => ({
  hasPhotosFeatureAccess: jest.fn().mockReturnValue(true),
}));

jest.mock('src/services/photos/database/photosLocalDB', () => ({
  photosLocalDB: {
    init: jest.fn().mockResolvedValue(undefined),
    getPendingAssets: jest.fn().mockResolvedValue([]),
    markPendingBulk: jest.fn().mockResolvedValue(undefined),
    markPendingEditBulk: jest.fn().mockResolvedValue(undefined),
    markSynced: jest.fn().mockResolvedValue(undefined),
    markSyncedLivePhoto: jest.fn().mockResolvedValue(undefined),
    markSyncedBurst: jest.fn().mockResolvedValue(undefined),
    markError: jest.fn().mockResolvedValue(undefined),
    markUploadBlocked: jest.fn().mockResolvedValue(undefined),
    clearUploadBlocks: jest.fn().mockResolvedValue(undefined),
    getStatus: jest.fn().mockResolvedValue(null),
    getIncompleteBurstAssets: jest.fn().mockResolvedValue([]),
    getIncompleteLivePhotos: jest.fn().mockResolvedValue([]),
    resetPairedVideoAttempts: jest.fn().mockResolvedValue(undefined),
    cleanupOrphanedAssetSync: jest.fn().mockResolvedValue(0),
    resetErrorsToPending: jest.fn().mockResolvedValue(undefined),
    getAssetUploadErroredCount: jest.fn().mockResolvedValue(0),
    getUploadBlockedCount: jest.fn().mockResolvedValue(0),
    hasAnyAssetSyncEntry: jest.fn().mockResolvedValue(true),
    close: jest.fn(),
    reset: jest.fn().mockResolvedValue(undefined),
    resetCloudAssets: jest.fn().mockResolvedValue(undefined),
    seedDayFoldersFromCloudAssets: jest.fn().mockResolvedValue(0),
  },
}));

jest.mock('src/services/photos/PhotoSyncManifestService', () => ({
  photoSyncManifestService: {
    uploadManifest: jest.fn().mockResolvedValue(undefined),
    maybeUploadManifest: jest.fn().mockResolvedValue(undefined),
    restoreManifest: jest.fn().mockResolvedValue(null),
  },
}));

// The cycle lifecycle (begin/end/isCycleRunning/waitForCycleEnd) is pure in-memory state, so the
// mocks delegate to the real implementation — drain and reentrancy tests exercise real logic.
const actualUploadQueue = jest.requireActual('src/services/photos/PhotoUploadQueue')
  .PhotoUploadQueue as typeof PhotoUploadQueue;

const mockStorageSelectors = storageSelectors as jest.Mocked<typeof storageSelectors>;
const mockHasPhotosFeatureAccess = hasPhotosFeatureAccess as jest.MockedFunction<typeof hasPhotosFeatureAccess>;
const mockAsyncStorage = asyncStorageService as jest.Mocked<typeof asyncStorageService>;
const mockCloudBrowser = photoCloudBrowser as jest.Mocked<typeof photoCloudBrowser>;
const mockPermissionService = photoPermissionService as jest.Mocked<typeof photoPermissionService>;
const mockPhotoDeviceManager = PhotoDeviceManager as jest.Mocked<typeof PhotoDeviceManager>;
const mockScanner = PhotoAssetScanner as jest.Mocked<typeof PhotoAssetScanner>;
const mockDeduplicator = PhotoDeduplicator as jest.Mocked<typeof PhotoDeduplicator>;
const mockPhotosLocalDB = photosLocalDB as jest.Mocked<typeof photosLocalDB>;
const mockPhotoSyncManifestService = photoSyncManifestService as jest.Mocked<typeof photoSyncManifestService>;
const mockUploadQueue = PhotoUploadQueue as jest.Mocked<typeof PhotoUploadQueue>;
const mockRetryIncompleteBursts = retryIncompleteBursts as jest.Mock;
const mockRetryIncompleteLivePhotos = retryIncompleteLivePhotos as jest.Mock;
const mockEvictCachedPairedVideo = PhotoAssetFetchService.evictCachedPairedVideo as jest.Mock;

const makeStore = () => {
  const store = configureStore({ reducer: { photos: photosReducer } });
  return { ...store, dispatch: store.dispatch as AppDispatch };
};

const flushAsyncWork = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

const getPersistedState = (): PhotosState => {
  const call = (mockAsyncStorage.saveItem.mock.calls as [string, string][]).findLast(
    ([key]) => key === 'photosSettings',
  );
  return JSON.parse(call![1]);
};

describe('photos slice', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    actualUploadQueue.endCycle(); // clear any cycle left over from a previous test
    mockUploadQueue.beginCycle.mockImplementation(actualUploadQueue.beginCycle);
    mockUploadQueue.endCycle.mockImplementation(actualUploadQueue.endCycle);
    mockUploadQueue.abortAll.mockImplementation(actualUploadQueue.abortAll);
    mockUploadQueue.isCycleRunning.mockImplementation(actualUploadQueue.isCycleRunning);
    mockUploadQueue.waitForCycleEnd.mockImplementation(actualUploadQueue.waitForCycleEnd);
    // Re-set default implementations after reset clears them
    mockAsyncStorage.saveItem.mockResolvedValue(undefined);
    mockAsyncStorage.getItem.mockResolvedValue(null);
    mockPhotoDeviceManager.ensureDeviceFolder.mockResolvedValue({
      deviceId: 'mock-device-id',
      plainName: 'Mock Device',
      bucket: 'mock-photos-bucket',
    });
    mockScanner.scanAll.mockResolvedValue([]);
    mockScanner.getAssetsByIds.mockResolvedValue([]);
    mockUploadQueue.start.mockResolvedValue(undefined);
    mockRetryIncompleteBursts.mockResolvedValue(0);
    mockRetryIncompleteLivePhotos.mockResolvedValue({ completedCount: 0, isQuotaExceeded: false });
    mockEvictCachedPairedVideo.mockResolvedValue(undefined);
    mockDeduplicator.getAssetsToSync.mockResolvedValue({ newAssets: [], editedAssets: [] });
    mockPhotosLocalDB.init.mockResolvedValue(undefined);
    mockPhotosLocalDB.getPendingAssets.mockResolvedValue([]);
    mockPhotosLocalDB.markPendingBulk.mockResolvedValue(undefined);
    mockPhotosLocalDB.markPendingEditBulk.mockResolvedValue(undefined);
    mockPhotosLocalDB.markSynced.mockResolvedValue(undefined);
    mockPhotosLocalDB.markSyncedBurst.mockResolvedValue(undefined);
    mockPhotosLocalDB.markError.mockResolvedValue(undefined);
    mockPhotosLocalDB.clearUploadBlocks.mockResolvedValue(undefined);
    mockPhotosLocalDB.getIncompleteBurstAssets.mockResolvedValue([]);
    mockPhotosLocalDB.getIncompleteLivePhotos.mockResolvedValue([]);
    mockPhotosLocalDB.resetPairedVideoAttempts.mockResolvedValue(undefined);
    mockPhotosLocalDB.hasAnyAssetSyncEntry.mockResolvedValue(true);
    mockPhotosLocalDB.reset.mockResolvedValue(undefined);
    mockPhotosLocalDB.resetCloudAssets.mockResolvedValue(undefined);
    mockPhotoSyncManifestService.uploadManifest.mockResolvedValue(undefined);
    mockPhotoSyncManifestService.maybeUploadManifest.mockResolvedValue(undefined);
    mockPhotoSyncManifestService.restoreManifest.mockResolvedValue(null);
    mockPhotosLocalDB.seedDayFoldersFromCloudAssets.mockResolvedValue(0);
    mockCloudBrowser.listDeviceFolders.mockResolvedValue({ devices: [], isFromNetwork: true });
    mockCloudBrowser.syncAllHistory.mockResolvedValue(undefined);
    mockCloudBrowser.syncDeltaChanges.mockResolvedValue(undefined);
    mockCloudBrowser.cleanupOrphanedAssetSync.mockResolvedValue(0);
    mockCloudBrowser.recordSyncedAsset.mockResolvedValue(undefined);
    mockCloudBrowser.subscribeToCloudIndexUpdates.mockReturnValue(jest.fn());
    // Prevent checkPermissionRevocationThunk from overwriting permissionStatus with undefined
    mockPermissionService.getStatus.mockResolvedValue('granted');
    mockHasPhotosFeatureAccess.mockReturnValue(true);
    (networkMonitorService.getNetworkStateAsync as jest.Mock).mockResolvedValue({
      type: NetworkStateType.WIFI,
      isConnected: true,
      isInternetReachable: true,
    });
    (networkMonitorService.subscribe as jest.Mock).mockReturnValue(jest.fn());
  });

  test('when the app starts for the first time, then backup is disabled and set to wifi-only with no permission yet', () => {
    const store = makeStore();
    const { enabled, networkCondition, permissionStatus } = store.getState().photos;

    expect(enabled).toBe(false);
    expect(networkCondition).toBe('wifi-only');
    expect(permissionStatus).toBe('undetermined');
  });

  test('when the app starts and backup settings were previously saved, then those settings are restored', async () => {
    const saved: PhotosState = {
      enabled: true,
      networkCondition: 'wifi-and-data',
      isICloudDownloadEnabled: false,
      permissionStatus: 'granted',
      syncStatus: 'idle',
      isPaused: false,
      pendingBackupAssets: 0,
      totalScannedAssets: 0,
      totalAssetsUploaded: 0,
      uploadProgressById: {},
      burstUploadProgressById: {},
      uploadingAssetIds: [],
      deviceId: null,
      photosBucket: null,
      sessionTotalAssets: 0,
      sessionUploadedAssets: 0,
      sessionBlockedAssets: 0,
      cloudFetchRevision: 0,
      isFetchingCloudHistory: false,
      disabledReason: null,
      sessionCompletedAssetIds: [],
      assetUploadErroredCount: 0,
      iCloudOnlyAssetCount: 0,
      iCloudOnlyBannerDismissal: null,
      isICloudOnlyBannerDismissedInSession: false,
      deviceStorageBlockedAssetCount: 0,
      isDeviceStorageBannerDismissed: false,
      freeSpaceWhenStorageFull: null,
    };
    mockAsyncStorage.getItem.mockResolvedValueOnce(JSON.stringify(saved));

    const store = makeStore();
    await store.dispatch(hydratePhotosStateThunk());

    expect(store.getState().photos.enabled).toBe(true);
    expect(store.getState().photos.networkCondition).toBe('wifi-and-data');
    expect(store.getState().photos.isICloudDownloadEnabled).toBe(false);
    expect(store.getState().photos.permissionStatus).toBe('granted');
  });

  test('when the app restarts and volatile state was previously persisted, then volatile state is not restored', async () => {
    mockAsyncStorage.getItem.mockResolvedValueOnce(
      JSON.stringify({
        enabled: true,
        isFetchingCloudHistory: true,
        syncStatus: 'uploading',
        uploadingAssetIds: ['a1'],
      }),
    );

    const store = makeStore();
    await store.dispatch(hydratePhotosStateThunk());

    expect(store.getState().photos.isFetchingCloudHistory).toBe(false);
    expect(store.getState().photos.syncStatus).toBe('idle');
    expect(store.getState().photos.uploadingAssetIds).toEqual([]);
  });

  test('when the app starts and only some settings were saved, then missing fields use their defaults', async () => {
    mockAsyncStorage.getItem.mockResolvedValueOnce(JSON.stringify({ enabled: true }));

    const store = makeStore();
    await store.dispatch(hydratePhotosStateThunk());

    expect(store.getState().photos.enabled).toBe(true);
    expect(store.getState().photos.networkCondition).toBe('wifi-only');
    expect(store.getState().photos.permissionStatus).toBe('undetermined');
  });

  test('when the app starts and saved settings are corrupted, then all defaults are used', async () => {
    mockAsyncStorage.getItem.mockResolvedValueOnce('NOT_JSON');

    const store = makeStore();
    await store.dispatch(hydratePhotosStateThunk());

    expect(store.getState().photos.enabled).toBe(false);
    expect(store.getState().photos.networkCondition).toBe('wifi-only');
    expect(store.getState().photos.permissionStatus).toBe('undetermined');
  });

  test('when the app starts and nothing was previously saved, then all defaults are used', async () => {
    mockAsyncStorage.getItem.mockResolvedValueOnce(null);

    const store = makeStore();
    await store.dispatch(hydratePhotosStateThunk());

    expect(store.getState().photos.enabled).toBe(false);
  });

  test('when the user tries to enable backup but their plan does not include access, then backup is denied without requesting permission', async () => {
    mockHasPhotosFeatureAccess.mockReturnValue(false);
    const store = makeStore();

    const result = await store.dispatch(enableBackupThunk()).unwrap();

    expect(result.isGranted).toBe(false);
    expect(store.getState().photos.enabled).toBe(false);
    expect(mockPermissionService.requestPermission).not.toHaveBeenCalled();
  });

  test('when the user enables backup and grants permission, then backup is turned on and saved', async () => {
    mockPermissionService.requestPermission.mockResolvedValueOnce('granted');

    const store = makeStore();
    const result = await store.dispatch(enableBackupThunk()).unwrap();

    expect(result.isGranted).toBe(true);
    expect(result.permissionStatus).toBe('granted');
    expect(store.getState().photos.enabled).toBe(true);
    expect(store.getState().photos.permissionStatus).toBe('granted');
    expect(getPersistedState()).toMatchObject({ enabled: true, permissionStatus: 'granted' });
  });

  test('when the user enables backup and grants limited permission, then backup is turned on and saved', async () => {
    mockPermissionService.requestPermission.mockResolvedValueOnce('limited');
    mockPermissionService.getStatus.mockResolvedValue('limited');

    const store = makeStore();
    const result = await store.dispatch(enableBackupThunk()).unwrap();

    expect(result.isGranted).toBe(true);
    expect(store.getState().photos.enabled).toBe(true);
    expect(store.getState().photos.permissionStatus).toBe('limited');
    expect(getPersistedState()).toMatchObject({ enabled: true, permissionStatus: 'limited' });
  });

  test('when the user enables backup but denies permission, then backup stays off and the denial is saved', async () => {
    mockPermissionService.getStatus.mockResolvedValueOnce('undetermined');
    mockPermissionService.requestPermission.mockResolvedValueOnce('denied');

    const store = makeStore();
    const result = await store.dispatch(enableBackupThunk()).unwrap();

    expect(result.isGranted).toBe(false);
    expect(store.getState().photos.enabled).toBe(false);
    expect(store.getState().photos.permissionStatus).toBe('denied');
    expect(getPersistedState()).toMatchObject({ enabled: false, permissionStatus: 'denied' });
  });

  test('when the user enables backup but permission status is undetermined, then backup stays off', async () => {
    mockPermissionService.getStatus.mockResolvedValueOnce('undetermined');
    mockPermissionService.requestPermission.mockResolvedValueOnce('undetermined');

    const store = makeStore();
    const result = await store.dispatch(enableBackupThunk()).unwrap();

    expect(result.isGranted).toBe(false);
    expect(store.getState().photos.enabled).toBe(false);
    expect(store.getState().photos.permissionStatus).toBe('undetermined');
  });

  test('when the user disables backup, then backup is turned off and the permission status is unchanged', async () => {
    mockPermissionService.requestPermission.mockResolvedValueOnce('granted');
    const store = makeStore();
    await store.dispatch(enableBackupThunk());

    await store.dispatch(disableBackupThunk());

    expect(store.getState().photos.enabled).toBe(false);
    expect(store.getState().photos.permissionStatus).toBe('granted');
    expect(getPersistedState()).toMatchObject({ enabled: false, permissionStatus: 'granted' });
  });

  test('when the user switches to wifi and mobile data, then the setting is saved', async () => {
    const store = makeStore();
    await store.dispatch(setNetworkConditionThunk('wifi-and-data'));

    expect(store.getState().photos.networkCondition).toBe('wifi-and-data');
    expect(getPersistedState()).toMatchObject({ networkCondition: 'wifi-and-data' });
  });

  test('when the permission check runs and backup is disabled, then no permission check is done', async () => {
    const store = makeStore();

    await store.dispatch(checkPermissionRevocationThunk());

    expect(mockPermissionService.getStatus).not.toHaveBeenCalled();
    expect(store.getState().photos.enabled).toBe(false);
  });

  test('when the permission check runs and the user has revoked access, then backup is automatically disabled', async () => {
    mockPermissionService.requestPermission.mockResolvedValueOnce('granted');
    mockPermissionService.getStatus.mockResolvedValueOnce('undetermined');
    mockPermissionService.getStatus.mockResolvedValueOnce('denied');

    const store = makeStore();
    await store.dispatch(enableBackupThunk());

    await store.dispatch(checkPermissionRevocationThunk());

    expect(store.getState().photos.enabled).toBe(false);
    expect(store.getState().photos.permissionStatus).toBe('denied');
    expect(getPersistedState()).toMatchObject({ enabled: false });
  });

  test('when the permission check runs and the user still has access granted, then backup continues running', async () => {
    mockPermissionService.requestPermission.mockResolvedValueOnce('granted');
    mockPermissionService.getStatus.mockResolvedValueOnce('granted');

    const store = makeStore();
    await store.dispatch(enableBackupThunk());

    await store.dispatch(checkPermissionRevocationThunk());

    expect(store.getState().photos.enabled).toBe(true);
    expect(store.getState().photos.permissionStatus).toBe('granted');
  });

  test('when the permission check runs and the user has limited access, then backup continues running', async () => {
    mockPermissionService.requestPermission.mockResolvedValueOnce('granted');
    mockPermissionService.getStatus.mockResolvedValueOnce('undetermined');
    mockPermissionService.getStatus.mockResolvedValueOnce('granted');
    mockPermissionService.getStatus.mockResolvedValueOnce('limited');

    const store = makeStore();
    await store.dispatch(enableBackupThunk());

    await store.dispatch(checkPermissionRevocationThunk());

    expect(store.getState().photos.enabled).toBe(true);
    expect(store.getState().photos.permissionStatus).toBe('limited');
  });

  test('when the user switches back to wifi-only, then the setting is updated and saved', async () => {
    const store = makeStore();
    await store.dispatch(setNetworkConditionThunk('wifi-and-data'));
    await store.dispatch(setNetworkConditionThunk('wifi-only'));

    expect(store.getState().photos.networkCondition).toBe('wifi-only');
    expect(mockAsyncStorage.saveItem).toHaveBeenCalledTimes(2);
    expect(getPersistedState()).toMatchObject({ networkCondition: 'wifi-only' });
  });

  test('when the device is first registered for backup, then a new device identifier is created and the photos bucket is stored', async () => {
    mockPhotoDeviceManager.ensureDeviceFolder.mockResolvedValueOnce({
      deviceId: 'new-device-id',
      plainName: 'New Device',
      bucket: 'mock-photos-bucket',
    });

    const store = makeStore();
    await store.dispatch(initDeviceIdThunk());

    expect(store.getState().photos.deviceId).toBe('new-device-id');
    expect(store.getState().photos.photosBucket).toBe('mock-photos-bucket');
  });

  test('when the device is registered for backup, then its identifier and photos bucket are saved for the next launch', async () => {
    mockPhotoDeviceManager.ensureDeviceFolder.mockResolvedValueOnce({
      deviceId: 'new-device-id',
      plainName: 'New Device',
      bucket: 'mock-photos-bucket',
    });

    const store = makeStore();
    await store.dispatch(initDeviceIdThunk());

    expect(getPersistedState()).toMatchObject({ deviceId: 'new-device-id', photosBucket: 'mock-photos-bucket' });
  });

  test('when the device was already registered for backup, then the existing identifier is reused', async () => {
    mockPhotoDeviceManager.ensureDeviceFolder.mockResolvedValueOnce({
      deviceId: 'existing-device-id',
      plainName: 'Existing Device',
      bucket: 'mock-photos-bucket',
    });

    const store = makeStore();
    await store.dispatch(initDeviceIdThunk());

    expect(store.getState().photos.deviceId).toBe('existing-device-id');
    expect(mockPhotoDeviceManager.ensureDeviceFolder).toHaveBeenCalledTimes(1);
  });

  test('when backup is disabled and discovery runs, then no photos are scanned', async () => {
    const store = makeStore();
    await store.dispatch(runDiscoveryThunk());

    expect(mockScanner.scanAll).not.toHaveBeenCalled();
    expect(store.getState().photos.syncStatus).toBe('idle');
  });

  test('when discovery runs, then pending backup count reflects what the database reports as pending', async () => {
    const assets = Array.from({ length: 10 }, (_, i) => ({ id: `asset-${i}` }));

    const store = makeStore();
    store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));
    mockScanner.scanAll.mockResolvedValueOnce(assets as never);
    mockDeduplicator.getAssetsToSync.mockResolvedValueOnce({ newAssets: assets.slice(3), editedAssets: [] } as never);
    mockPhotosLocalDB.init.mockResolvedValueOnce(undefined);
    // First discovery run: DB reports 7 pending
    mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce(assets.slice(3) as never);
    await store.dispatch(runDiscoveryThunk());

    expect(store.getState().photos.pendingBackupAssets).toBe(7);
    expect(store.getState().photos.totalScannedAssets).toBe(10);

    // Second discovery run: DB now reports only 2 pending (simulating some were uploaded)
    jest.clearAllMocks();
    mockScanner.scanAll.mockResolvedValueOnce(assets as never);
    mockDeduplicator.getAssetsToSync.mockResolvedValueOnce({ newAssets: assets.slice(8), editedAssets: [] } as never);
    mockPhotosLocalDB.init.mockResolvedValueOnce(undefined);
    mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce(assets.slice(8) as never);
    await store.dispatch(runDiscoveryThunk());

    expect(store.getState().photos.pendingBackupAssets).toBe(2);
    expect(store.getState().photos.syncStatus).toBe('idle');
  });

  test('when no photos are found on the device, then zero photos are pending and the status returns to idle', async () => {
    const store = makeStore();
    store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));

    mockScanner.scanAll.mockResolvedValueOnce([] as never);
    mockDeduplicator.getAssetsToSync.mockResolvedValueOnce({ newAssets: [], editedAssets: [] } as never);
    mockPhotosLocalDB.init.mockResolvedValueOnce(undefined);
    await store.dispatch(runDiscoveryThunk());

    expect(store.getState().photos.pendingBackupAssets).toBe(0);
    expect(store.getState().photos.totalScannedAssets).toBe(0);
    expect(store.getState().photos.syncStatus).toBe('idle');
  });

  test('when another cycle starts uploading while discovery is still running, then discovery leaves sync status as uploading instead of idle', async () => {
    const store = makeStore();
    store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));

    mockScanner.scanAll.mockResolvedValueOnce([] as never);
    // Simulate a concurrent chain (e.g. the app coming back to the foreground) beginning its own
    // upload cycle while this discovery run is still in flight.
    mockDeduplicator.getAssetsToSync.mockImplementationOnce(async () => {
      actualUploadQueue.beginCycle();
      return { newAssets: [], editedAssets: [] };
    });
    await store.dispatch(runDiscoveryThunk());

    expect(store.getState().photos.syncStatus).toBe('uploading');
  });

  test('when a backup cycle starts and backup is disabled, then no photos are scanned', async () => {
    const store = makeStore();
    await store.dispatch(runBackupCycleThunk());

    expect(mockScanner.scanAll).not.toHaveBeenCalled();
    expect(mockPhotoDeviceManager.ensureDeviceFolder).not.toHaveBeenCalled();
  });

  test('when a backup cycle starts and the user has revoked permission, then no photos are scanned and backup is disabled', async () => {
    const store = makeStore();
    store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));
    mockPermissionService.getStatus.mockResolvedValueOnce('denied');

    await store.dispatch(runBackupCycleThunk());

    expect(mockScanner.scanAll).not.toHaveBeenCalled();
    expect(store.getState().photos.enabled).toBe(false);
  });

  test('when a backup cycle starts and there are no pending assets, then the sync completes without uploading', async () => {
    const store = makeStore();
    store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));
    mockPermissionService.getStatus.mockResolvedValueOnce('granted');
    mockPhotoDeviceManager.ensureDeviceFolder.mockResolvedValueOnce({
      deviceId: 'device-id',
      plainName: 'Device',
      bucket: 'mock-photos-bucket',
    });
    const assets = Array.from({ length: 5 }, (_, i) => ({ id: `asset-${i}` }));
    mockScanner.scanAll.mockResolvedValueOnce(assets as never);
    mockDeduplicator.getAssetsToSync.mockResolvedValueOnce({ newAssets: assets, editedAssets: [] } as never);
    mockPhotosLocalDB.init.mockResolvedValueOnce(undefined);
    // First call: inside runDiscoveryThunk, to count total pending assets
    mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce(assets as never);
    // Second call: inside runUploadThunk — returning empty triggers the early-return synced path
    mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([]);

    await store.dispatch(runBackupCycleThunk());
    await Promise.resolve();

    expect(mockPhotoDeviceManager.ensureDeviceFolder).toHaveBeenCalledTimes(1);
    expect(mockScanner.scanAll).toHaveBeenCalledTimes(1);
    expect(store.getState().photos.pendingBackupAssets).toBe(5);
    expect(store.getState().photos.syncStatus).toBe('synced');
  });

  describe('full cloud history sync', () => {
    test('when the sync starts, then the cloud history is fetched exactly once', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true }));

      await store.dispatch(runFullCloudHistorySyncThunk());

      expect(mockCloudBrowser.syncAllHistory).toHaveBeenCalledTimes(1);
    });

    test('when the sync runs, then the delta skips months checked since the cycle started', async () => {
      const startedAt = Date.now();
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true }));

      await store.dispatch(runFullCloudHistorySyncThunk());

      const { skipMonthsCheckedSince } = mockCloudBrowser.syncDeltaChanges.mock.calls[0][0];
      expect(skipMonthsCheckedSince).toBeGreaterThanOrEqual(startedAt);
      expect(skipMonthsCheckedSince).toBeLessThanOrEqual(Date.now());
    });

    test('when the cloud history reports a fetched month, then the revision counter advances for each call', async () => {
      mockCloudBrowser.syncAllHistory.mockImplementationOnce(async ({ onMonthFetched }) => {
        onMonthFetched?.();
        onMonthFetched?.();
        onMonthFetched?.();
      });

      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true }));
      const before = store.getState().photos.cloudFetchRevision;

      await store.dispatch(runFullCloudHistorySyncThunk());

      expect(store.getState().photos.cloudFetchRevision).toBe(before + 3);
    });

    test('when backup is disabled, then the ongoing sync is cancelled', async () => {
      let capturedIsCancelled: (() => boolean) | undefined;
      mockCloudBrowser.syncAllHistory.mockImplementationOnce(async ({ isCancelled }) => {
        capturedIsCancelled = isCancelled;
      });

      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true }));

      await store.dispatch(runFullCloudHistorySyncThunk());
      store.dispatch(photosSlice.actions.setState({ enabled: false }));

      expect(capturedIsCancelled?.()).toBe(true);
    });

    test('when backup is disabled, then the cloud history sync does not start', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: false }));

      await store.dispatch(runFullCloudHistorySyncThunk());

      expect(mockPhotosLocalDB.init).not.toHaveBeenCalled();
      expect(mockCloudBrowser.syncAllHistory).not.toHaveBeenCalled();
    });

    test('when the cloud sync finishes, then the fetching flag is cleared', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true }));

      await store.dispatch(runFullCloudHistorySyncThunk());

      expect(store.getState().photos.isFetchingCloudHistory).toBe(false);
    });

    test('when syncAllHistory throws, then isFetchingCloudHistory returns to false', async () => {
      mockCloudBrowser.syncAllHistory.mockRejectedValueOnce(new Error('cloud sync failed'));

      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true }));

      await store.dispatch(runFullCloudHistorySyncThunk());

      expect(store.getState().photos.isFetchingCloudHistory).toBe(false);
    });

    test('when the full sync finishes, then the delta check runs afterwards against what it wrote', async () => {
      const order: string[] = [];
      mockCloudBrowser.syncAllHistory.mockImplementationOnce(async () => {
        order.push('fullSync');
      });
      mockCloudBrowser.syncDeltaChanges.mockImplementationOnce(async () => {
        order.push('delta');
      });

      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true }));

      await store.dispatch(runFullCloudHistorySyncThunk());

      expect(order).toEqual(['fullSync', 'delta']);
    });

    test('when the full sync fails, then the delta check still runs', async () => {
      mockCloudBrowser.syncAllHistory.mockRejectedValueOnce(new Error('cloud sync failed'));

      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true }));

      await store.dispatch(runFullCloudHistorySyncThunk());

      expect(mockCloudBrowser.syncDeltaChanges).toHaveBeenCalledTimes(1);
    });

    test('when triggered as a force refresh, then the cache is bypassed', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true }));

      await store.dispatch(runFullCloudHistorySyncThunk({ force: true }));

      expect(mockCloudBrowser.syncAllHistory).toHaveBeenCalledWith(expect.objectContaining({ force: true }));
    });
  });

  describe('force refresh', () => {
    test('when backup is disabled, then the thunk returns without dispatching cloud sync', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: false }));

      await store.dispatch(forceRefreshThunk());

      expect(mockCloudBrowser.syncAllHistory).not.toHaveBeenCalled();
    });

    test('when sync is already scanning, then the thunk returns without dispatching cloud sync', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, syncStatus: 'scanning' }));

      await store.dispatch(forceRefreshThunk());

      expect(mockCloudBrowser.syncAllHistory).not.toHaveBeenCalled();
    });

    test('when sync is already uploading, then the thunk returns without dispatching cloud sync', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, syncStatus: 'uploading' }));

      await store.dispatch(forceRefreshThunk());

      expect(mockCloudBrowser.syncAllHistory).not.toHaveBeenCalled();
    });

    test('when a cloud history sync is already running, then the thunk returns without starting another one', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, isFetchingCloudHistory: true }));

      await store.dispatch(forceRefreshThunk());

      expect(mockCloudBrowser.syncAllHistory).not.toHaveBeenCalled();
    });

    test('when the thunk runs, then cloud sync is dispatched with force true and discovery runs', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));

      await store.dispatch(forceRefreshThunk());

      expect(mockCloudBrowser.syncAllHistory).toHaveBeenCalledWith(expect.objectContaining({ force: true }));
      expect(mockScanner.scanAll).toHaveBeenCalled();
    });

    test('when the thunk runs, then the device folder is re-validated before cloud sync starts', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));

      await store.dispatch(forceRefreshThunk());

      expect(mockPhotoDeviceManager.ensureDeviceFolder).toHaveBeenCalledTimes(1);
      const ensureCallOrder = mockPhotoDeviceManager.ensureDeviceFolder.mock.invocationCallOrder[0];
      const syncCallOrder = mockCloudBrowser.syncAllHistory.mock.invocationCallOrder[0];
      expect(ensureCallOrder).toBeLessThan(syncCallOrder);
    });

    test('when discovery finds pending assets, then upload runs', async () => {
      mockScanner.scanAll.mockResolvedValueOnce([{ id: 'a1' }] as never);
      mockDeduplicator.getAssetsToSync.mockResolvedValueOnce({
        newAssets: [{ id: 'a1' }],
        editedAssets: [],
      } as never);
      // First call: inside runDiscoveryThunk, sets pendingBackupAssets
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      // Second call: inside runUploadThunk, provides assets for the upload jobs
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1' }] as never);

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );

      await store.dispatch(forceRefreshThunk());

      expect(mockUploadQueue.start).toHaveBeenCalled();
    });

    test('when the user forces a refresh, then Live Photos still waiting for their video get their attempts back', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));

      await store.dispatch(forceRefreshThunk());

      expect(mockPhotosLocalDB.resetPairedVideoAttempts).toHaveBeenCalled();
    });

    test('when the only pending work is a Live Photo missing its video, then a forced refresh starts the upload', async () => {
      mockPhotosLocalDB.getIncompleteLivePhotos.mockResolvedValue([{ assetId: 'live-1' }] as never);
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );

      await store.dispatch(forceRefreshThunk());

      expect(mockRetryIncompleteLivePhotos).toHaveBeenCalled();
    });

    test('when discovery finds no pending assets, then upload does not run', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));

      await store.dispatch(forceRefreshThunk());

      expect(mockUploadQueue.start).not.toHaveBeenCalled();
    });
  });

  describe('backup cycle', () => {
    test('when the backup cycle runs, then cloud history sync and discovery both run', async () => {
      mockPhotoDeviceManager.ensureDeviceFolder.mockResolvedValue({
        deviceId: 'device-id',
        plainName: 'Device',
        bucket: 'mock-photos-bucket',
      });

      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));
      mockPermissionService.getStatus.mockResolvedValue('granted');

      await store.dispatch(runBackupCycleThunk());

      expect(mockCloudBrowser.syncAllHistory).toHaveBeenCalled();
      expect(mockScanner.scanAll).toHaveBeenCalled();
    });

    test('when a backup cycle runs and a device id is already stored, then the device folder is still re-validated', async () => {
      mockPhotoDeviceManager.ensureDeviceFolder.mockResolvedValue({
        deviceId: 'recreated-device-id',
        plainName: 'Device',
        bucket: 'recreated-bucket',
      });

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'stale-device-id',
          photosBucket: 'stale-bucket',
        }),
      );
      mockPermissionService.getStatus.mockResolvedValue('granted');

      await store.dispatch(runBackupCycleThunk());

      expect(mockPhotoDeviceManager.ensureDeviceFolder).toHaveBeenCalledTimes(1);
      expect(store.getState().photos.deviceId).toBe('recreated-device-id');
      expect(store.getState().photos.photosBucket).toBe('recreated-bucket');
    });

    test('when the user does not have plan access and backup is active, then backup is disabled and the reason is set to plan-restricted', async () => {
      mockHasPhotosFeatureAccess.mockReturnValue(false);
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));

      await store.dispatch(runBackupCycleThunk());

      expect(store.getState().photos.enabled).toBe(false);
      expect(store.getState().photos.disabledReason).toBe('plan-restricted');
      expect(mockPhotoDeviceManager.ensureDeviceFolder).not.toHaveBeenCalled();
    });

    test('when the user does not have plan access and backup is already off, then the thunk exits without re-disabling', async () => {
      mockHasPhotosFeatureAccess.mockReturnValue(false);
      const store = makeStore();

      await store.dispatch(runBackupCycleThunk());

      expect(store.getState().photos.enabled).toBe(false);
      expect(store.getState().photos.disabledReason).toBeNull();
      expect(mockPhotoDeviceManager.ensureDeviceFolder).not.toHaveBeenCalled();
    });

    test('when the user has plan access, then the backup cycle runs without interruption', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));
      mockPermissionService.getStatus.mockResolvedValue('granted');

      await store.dispatch(runBackupCycleThunk());

      expect(mockPhotoDeviceManager.ensureDeviceFolder).toHaveBeenCalled();
      expect(mockCloudBrowser.syncAllHistory).toHaveBeenCalled();
    });

    test('when the backup cycle runs while paused, then discovery runs but the upload is skipped and sync status is paused', async () => {
      mockPhotoDeviceManager.ensureDeviceFolder.mockResolvedValue({
        deviceId: 'device-id',
        plainName: 'Device',
        bucket: 'mock-photos-bucket',
      });
      mockDeduplicator.getAssetsToSync.mockResolvedValueOnce({ newAssets: [{ id: 'a1' } as never], editedAssets: [] });

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          isPaused: true,
        }),
      );
      mockPermissionService.getStatus.mockResolvedValue('granted');

      await store.dispatch(runBackupCycleThunk());

      expect(mockScanner.scanAll).toHaveBeenCalled();
      expect(mockUploadQueue.start).not.toHaveBeenCalled();
      expect(store.getState().photos.syncStatus).toBe('paused');
    });
  });

  describe('restoring the local database from the sync manifest', () => {
    test('when the local database already has state, then no manifest restore is attempted', async () => {
      mockPhotosLocalDB.hasAnyAssetSyncEntry.mockResolvedValue(true);
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ deviceId: 'device-1', photosBucket: 'bucket-1' }));

      await store.dispatch(restoreLocalDbFromManifestThunk());

      expect(mockPhotoSyncManifestService.restoreManifest).not.toHaveBeenCalled();
    });

    test('when the local database is empty and a device is registered, then the manifest is checked for a restore', async () => {
      mockPhotosLocalDB.hasAnyAssetSyncEntry.mockResolvedValue(false);
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ deviceId: 'device-1', photosBucket: 'bucket-1' }));

      await store.dispatch(restoreLocalDbFromManifestThunk());

      expect(mockPhotoSyncManifestService.restoreManifest).toHaveBeenCalledWith('device-1');
    });

    test('when there is no device registered yet, then no manifest restore is attempted', async () => {
      mockPhotosLocalDB.hasAnyAssetSyncEntry.mockResolvedValue(false);
      const store = makeStore();

      await store.dispatch(restoreLocalDbFromManifestThunk());

      expect(mockPhotoSyncManifestService.restoreManifest).not.toHaveBeenCalled();
    });

    test('when a backup cycle runs on a freshly emptied database, then the manifest restore is attempted before discovery starts', async () => {
      mockPhotosLocalDB.hasAnyAssetSyncEntry.mockResolvedValue(false);
      const callOrder: string[] = [];
      mockPhotoSyncManifestService.restoreManifest.mockImplementation(async () => {
        callOrder.push('restoreManifest');
        return null;
      });
      mockScanner.scanAll.mockImplementation(async () => {
        callOrder.push('scanAll');
        return [];
      });

      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));
      mockPermissionService.getStatus.mockResolvedValue('granted');

      await store.dispatch(runBackupCycleThunk());

      expect(callOrder).toEqual(['restoreManifest', 'scanAll']);
    });
  });

  describe('signing out', () => {
    test('when the user signs out with a device already registered, then the manifest is uploaded before local state is wiped', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ deviceId: 'device-1', photosBucket: 'bucket-1' }));

      await store.dispatch(signOutThunk());

      expect(mockPhotoSyncManifestService.uploadManifest).toHaveBeenCalledWith('device-1', 'bucket-1');
      expect(mockPhotosLocalDB.reset).toHaveBeenCalled();
      expect(mockPhotosLocalDB.resetCloudAssets).toHaveBeenCalled();
    });

    test('when sign out starts, then enabled is flipped to false right away so a still-running cloud history sync cancels itself instead of running to completion', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ deviceId: 'device-1', photosBucket: 'bucket-1', enabled: true }));

      await store.dispatch(signOutThunk());

      expect(store.getState().photos.enabled).toBe(false);
    });

    test('when the user signs out without a device registered yet, then no manifest upload is attempted', async () => {
      const store = makeStore();

      await store.dispatch(signOutThunk());

      expect(mockPhotoSyncManifestService.uploadManifest).not.toHaveBeenCalled();
      expect(mockPhotosLocalDB.reset).toHaveBeenCalled();
    });

    test('when uploading the manifest fails during sign out, then local state is still wiped', async () => {
      mockPhotoSyncManifestService.uploadManifest.mockRejectedValue(new Error('network error'));
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ deviceId: 'device-1', photosBucket: 'bucket-1' }));

      await store.dispatch(signOutThunk());

      expect(mockPhotosLocalDB.reset).toHaveBeenCalled();
      expect(mockPhotosLocalDB.resetCloudAssets).toHaveBeenCalled();
    });

    test('when the user signs out, then the database is closed before it is wiped', async () => {
      const store = makeStore();

      await store.dispatch(signOutThunk());

      const closeOrder = mockPhotosLocalDB.close.mock.invocationCallOrder[0];
      expect(closeOrder).toBeLessThan(mockPhotosLocalDB.reset.mock.invocationCallOrder[0]);
      expect(closeOrder).toBeLessThan(mockPhotosLocalDB.resetCloudAssets.mock.invocationCallOrder[0]);
    });

    test('when the user signs out with a device registered, then the database is closed only after the manifest upload', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ deviceId: 'device-1', photosBucket: 'bucket-1' }));

      await store.dispatch(signOutThunk());

      expect(mockPhotoSyncManifestService.uploadManifest.mock.invocationCallOrder[0]).toBeLessThan(
        mockPhotosLocalDB.close.mock.invocationCallOrder[0],
      );
    });

    test('when an upload cycle is still finishing when sign out starts, then local state is not wiped until the cycle drains', async () => {
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'bucket-1',
        }),
      );
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);

      let releaseUploadCycle!: () => void;
      mockUploadQueue.start.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            releaseUploadCycle = resolve;
          }),
      );

      const uploadCyclePromise = store.dispatch(runUploadThunk());
      await flushAsyncWork();

      const signOutPromise = store.dispatch(signOutThunk());
      await flushAsyncWork();

      expect(mockPhotosLocalDB.reset).not.toHaveBeenCalled();

      releaseUploadCycle();
      await uploadCyclePromise;
      await signOutPromise;

      expect(mockPhotosLocalDB.reset).toHaveBeenCalled();
    });

    test('when a backup cycle is dispatched while sign out is in progress, then it returns immediately without touching device or restore state', async () => {
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'bucket-1',
        }),
      );

      let releaseManifestUpload!: () => void;
      mockPhotoSyncManifestService.uploadManifest.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            releaseManifestUpload = resolve;
          }),
      );

      const signOutPromise = store.dispatch(signOutThunk());
      await flushAsyncWork();

      await store.dispatch(runBackupCycleThunk());

      expect(mockPhotoDeviceManager.ensureDeviceFolder).not.toHaveBeenCalled();
      expect(mockPhotoSyncManifestService.restoreManifest).not.toHaveBeenCalled();

      releaseManifestUpload();
      await signOutPromise;
    });
  });

  describe('downloading from iCloud', () => {
    const makeBackupStore = () => {
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'bucket-1',
        }),
      );
      return store;
    };

    const failWithAssetOnlyInICloud = (beforeFailing?: () => void) => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([
        {
          assetId: 'a1',
          status: 'pending',
          remoteFileId: null,
          pairedVideoRemoteFileId: null,
          isBurst: false,
          burstMemberCount: null,
        },
      ]);
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _bucket, callbacks) => {
        beforeFailing?.();
        await callbacks.onAssetError?.('a1', new AssetOnlyInICloudError('a1'));
      });
    };

    test('when the setting was never saved, then downloading from iCloud is on', async () => {
      mockAsyncStorage.getItem.mockResolvedValueOnce(JSON.stringify({ enabled: true }));
      const store = makeStore();

      await store.dispatch(hydratePhotosStateThunk());

      expect(store.getState().photos.isICloudDownloadEnabled).toBe(true);
    });

    test('when the user turns it off, then it is saved and no backup starts', async () => {
      const store = makeBackupStore();

      await store.dispatch(setICloudDownloadEnabledThunk(false));
      await flushAsyncWork();

      expect(getPersistedState().isICloudDownloadEnabled).toBe(false);
      expect(mockPhotosLocalDB.clearUploadBlocks).not.toHaveBeenCalledWith('icloud_only');
      expect(mockScanner.scanAll).not.toHaveBeenCalled();
    });

    test('when the user turns it back on, then the assets on hold are released and a backup starts', async () => {
      const store = makeBackupStore();
      store.dispatch(photosSlice.actions.setICloudDownloadEnabled(false));

      await store.dispatch(setICloudDownloadEnabledThunk(true));
      await flushAsyncWork();

      expect(getPersistedState().isICloudDownloadEnabled).toBe(true);
      expect(mockPhotosLocalDB.clearUploadBlocks).toHaveBeenCalledWith('icloud_only');
      expect(mockScanner.scanAll).toHaveBeenCalled();
    });

    test('when it is turned back on during a backup, then the next backup waits for the current one to end', async () => {
      const store = makeBackupStore();
      mockUploadQueue.beginCycle();

      const settingChange = store.dispatch(setICloudDownloadEnabledThunk(true));
      await flushAsyncWork();
      expect(mockScanner.scanAll).not.toHaveBeenCalled();

      mockUploadQueue.endCycle();
      await settingChange;
      await flushAsyncWork();
      expect(mockScanner.scanAll).toHaveBeenCalled();
    });

    test('when an asset is only in iCloud and downloading is off, then it is put on hold instead of marked as failed', async () => {
      const store = makeBackupStore();
      store.dispatch(photosSlice.actions.setICloudDownloadEnabled(false));
      failWithAssetOnlyInICloud();

      await store.dispatch(runUploadThunk());

      expect(mockPhotosLocalDB.markUploadBlocked).toHaveBeenCalledWith('a1', 'icloud_only');
      expect(mockPhotosLocalDB.markError).not.toHaveBeenCalled();
      expect(store.getState().photos.syncStatus).toBe('synced');
    });

    test('when downloading is turned on while an asset is being read, then that asset is not put on hold', async () => {
      const store = makeBackupStore();
      store.dispatch(photosSlice.actions.setICloudDownloadEnabled(false));
      failWithAssetOnlyInICloud(() => store.dispatch(photosSlice.actions.setICloudDownloadEnabled(true)));

      await store.dispatch(runUploadThunk());

      expect(mockPhotosLocalDB.markUploadBlocked).not.toHaveBeenCalled();
      expect(mockPhotosLocalDB.markError).not.toHaveBeenCalled();
    });

    test('when the app starts, then the assets on hold are checked again', async () => {
      await makeStore().dispatch(hydratePhotosStateThunk());

      expect(mockPhotosLocalDB.clearUploadBlocks).toHaveBeenCalledWith('icloud_only');
    });

    test('when the assets on hold cannot be released at start, then the saved settings are still loaded', async () => {
      mockPhotosLocalDB.clearUploadBlocks.mockRejectedValueOnce(new Error('database error'));
      mockAsyncStorage.getItem.mockResolvedValueOnce(JSON.stringify({ enabled: true }));
      const store = makeStore();

      await store.dispatch(hydratePhotosStateThunk());

      expect(store.getState().photos.enabled).toBe(true);
    });

    test('when a backup runs, then every upload step follows the current value of the setting', async () => {
      const store = makeBackupStore();
      failWithAssetOnlyInICloud();
      mockPhotosLocalDB.getIncompleteLivePhotos.mockResolvedValueOnce([
        {
          assetId: 'live-photo-1',
          pairedVideoRemoteFileId: null,
          fileName: null,
          creationTime: 1,
          modificationTime: 1,
        },
      ]);

      await store.dispatch(runUploadThunk());

      const settingReaders = [
        mockRetryIncompleteBursts.mock.lastCall[0].getShouldDownloadFromICloud,
        mockUploadQueue.start.mock.lastCall?.[3].getShouldDownloadFromICloud,
        mockRetryIncompleteLivePhotos.mock.lastCall[0].getShouldDownloadFromICloud,
      ];
      store.dispatch(photosSlice.actions.setICloudDownloadEnabled(false));
      expect(settingReaders.map((readSetting) => readSetting?.())).toEqual([false, false, false]);
      store.dispatch(photosSlice.actions.setICloudDownloadEnabled(true));
      expect(settingReaders.map((readSetting) => readSetting?.())).toEqual([true, true, true]);
    });

    test('when a backup ends, then the number of assets that are only in iCloud is updated', async () => {
      const store = makeBackupStore();
      failWithAssetOnlyInICloud();
      mockPhotosLocalDB.getUploadBlockedCount.mockResolvedValue(3);

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.iCloudOnlyAssetCount).toBe(3);
      expect(mockPhotosLocalDB.getUploadBlockedCount).toHaveBeenCalledWith('icloud_only');
    });

    test('when the user uploads by hand the assets that were on hold, then they stop counting as only in iCloud', async () => {
      const store = makeBackupStore();
      store.dispatch(photosSlice.actions.setICloudOnlyAssetCount(3));
      mockPhotosLocalDB.getUploadBlockedCount.mockResolvedValue(0);
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1' }] as never);

      await store.dispatch(uploadAssetsManuallyThunk({ assetIds: ['a1'], signal: new AbortController().signal }));

      expect(store.getState().photos.iCloudOnlyAssetCount).toBe(0);
    });

    test('when the user forces a refresh, then the number of assets only in iCloud is kept until they are checked again', async () => {
      const store = makeBackupStore();
      store.dispatch(photosSlice.actions.setICloudOnlyAssetCount(3));
      mockPhotosLocalDB.getUploadBlockedCount.mockResolvedValue(0);
      let countDuringScan: number | undefined;
      mockScanner.scanAll.mockImplementationOnce(async () => {
        countDuringScan = store.getState().photos.iCloudOnlyAssetCount;
        return [];
      });

      await store.dispatch(forceRefreshThunk());

      expect(countDuringScan).toBe(3);
      expect(store.getState().photos.iCloudOnlyAssetCount).toBe(0);
    });

    test('when the user closes the banner, then the date and the number of assets are remembered after a restart', async () => {
      const store = makeBackupStore();
      store.dispatch(photosSlice.actions.setICloudOnlyAssetCount(3));

      await store.dispatch(dismissICloudOnlyBannerThunk());

      expect(store.getState().photos.isICloudOnlyBannerDismissedInSession).toBe(true);
      const savedDismissal = getPersistedState().iCloudOnlyBannerDismissal;
      expect(savedDismissal).toEqual({ dismissedAt: expect.any(Number), assetCount: 3 });

      mockAsyncStorage.getItem.mockResolvedValueOnce(JSON.stringify(getPersistedState()));
      const restartedStore = makeStore();
      await restartedStore.dispatch(hydratePhotosStateThunk());
      expect(restartedStore.getState().photos.iCloudOnlyBannerDismissal).toEqual(savedDismissal);
      expect(restartedStore.getState().photos.isICloudOnlyBannerDismissedInSession).toBe(false);
    });

    test('when the user forces a refresh, then the assets on hold are checked again', async () => {
      const store = makeBackupStore();

      await store.dispatch(forceRefreshThunk());

      expect(mockPhotosLocalDB.clearUploadBlocks).toHaveBeenCalledWith('icloud_only');
    });
  });

  describe('device without space for the originals in iCloud', () => {
    const FREE_SPACE_WHEN_FULL = 50 * 1024 * 1024;
    const MANY_FREED_BYTES = 500 * 1024 * 1024;
    const FEW_FREED_BYTES = 1024;
    let getFreeSpace: jest.SpyInstance;
    let blockedCount: number;

    const makeBackupStore = (state: Partial<PhotosState> = {}) => {
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'bucket-1',
          ...state,
        }),
      );
      return store;
    };

    const failForLackOfSpace = (assetId = 'a1') => {
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _bucket, callbacks) => {
        await callbacks.onAssetError?.(assetId, new DeviceStorageFullError(assetId));
      });
    };

    const arrangePendingAsset = () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([
        {
          assetId: 'a1',
          status: 'pending',
          remoteFileId: null,
          pairedVideoRemoteFileId: null,
          isBurst: false,
          burstMemberCount: null,
        },
      ]);
    };

    beforeEach(() => {
      blockedCount = 0;
      getFreeSpace = jest.spyOn(fileSystemService, 'getFreeSpace').mockResolvedValue(FREE_SPACE_WHEN_FULL);
      mockPhotosLocalDB.getUploadBlockedCount.mockImplementation(async (reason) =>
        reason === 'device_storage' ? blockedCount : 0,
      );
      mockPhotosLocalDB.markUploadBlocked.mockImplementation(async () => {
        blockedCount += 1;
      });
      mockPhotosLocalDB.clearUploadBlocks.mockImplementation(async (reason) => {
        blockedCount = reason === 'device_storage' ? 0 : blockedCount;
      });
    });

    afterEach(() => {
      getFreeSpace.mockRestore();
      mockPhotosLocalDB.getUploadBlockedCount.mockReset().mockResolvedValue(0);
      mockPhotosLocalDB.markUploadBlocked.mockReset().mockResolvedValue(undefined);
      mockPhotosLocalDB.clearUploadBlocks.mockReset().mockResolvedValue(undefined);
    });

    test('when an asset does not fit, then it is put on hold instead of marked as failed', async () => {
      const store = makeBackupStore();
      arrangePendingAsset();
      failForLackOfSpace();

      await store.dispatch(runUploadThunk());

      expect(mockPhotosLocalDB.markUploadBlocked).toHaveBeenCalledWith('a1', 'device_storage');
      expect(mockPhotosLocalDB.markError).not.toHaveBeenCalled();
      expect(store.getState().photos).toMatchObject({
        deviceStorageBlockedAssetCount: 1,
        freeSpaceWhenStorageFull: FREE_SPACE_WHEN_FULL,
      });
    });

    test('when several assets are put on hold during a backup, then they are counted in a single update', async () => {
      const store = makeBackupStore();
      arrangePendingAsset();
      const blockedCounts = new Set<number>();
      const unsubscribe = store.subscribe(() => blockedCounts.add(store.getState().photos.sessionBlockedAssets));
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _bucket, callbacks) => {
        await callbacks.onAssetError?.('a1', new DeviceStorageFullError('a1'));
        await callbacks.onAssetError?.('a2', new DeviceStorageFullError('a2'));
        await callbacks.onAssetError?.('a3', new Error('network error'));
      });

      await store.dispatch(runUploadThunk());
      unsubscribe();

      expect([...blockedCounts]).toEqual([0, 2]);
    });

    test('when a new backup starts, then the assets put on hold in the previous one are no longer counted', async () => {
      const store = makeBackupStore({ sessionBlockedAssets: 4 });
      arrangePendingAsset();

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.sessionBlockedAssets).toBe(0);
    });

    test('when a burst and a Live Photo are put on hold during a backup, then both are counted', async () => {
      const store = makeBackupStore();
      mockPhotosLocalDB.getIncompleteLivePhotos.mockResolvedValueOnce([
        { assetId: 'live-1', pairedVideoRemoteFileId: null, fileName: null, creationTime: 1, modificationTime: 1 },
      ]);
      mockRetryIncompleteBursts.mockImplementationOnce(async ({ onBurstBlocked }) => {
        await onBurstBlocked('icloud_only');
        return 0;
      });
      mockRetryIncompleteLivePhotos.mockImplementationOnce(async ({ onLivePhotoBlocked }) => {
        await onLivePhotoBlocked('icloud_only');
        return { completedCount: 0, isQuotaExceeded: false };
      });

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.sessionBlockedAssets).toBe(2);
    });

    test('when the user uploads by hand an asset that is put on hold, then it is not counted in the backup', async () => {
      const store = makeBackupStore();
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1' }] as never);
      failForLackOfSpace();

      await store.dispatch(uploadAssetsManuallyThunk({ assetIds: ['a1'], signal: new AbortController().signal }));

      expect(mockPhotosLocalDB.markUploadBlocked).toHaveBeenCalledWith('a1', 'device_storage');
      expect(store.getState().photos.sessionBlockedAssets).toBe(0);
    });

    test('when an asset is put on hold while the backup is still running, then it is counted before the backup ends', async () => {
      jest.useFakeTimers();
      try {
        const store = makeBackupStore();
        arrangePendingAsset();
        let blockedCountDuringBackup: number | undefined;
        mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _bucket, callbacks) => {
          await callbacks.onAssetError?.('a1', new DeviceStorageFullError('a1'));
          jest.advanceTimersByTime(1000);
          blockedCountDuringBackup = store.getState().photos.sessionBlockedAssets;
        });

        await store.dispatch(runUploadThunk());

        expect(blockedCountDuringBackup).toBe(1);
      } finally {
        jest.useRealTimers();
      }
    });

    test.each([
      ['turns on downloading from iCloud', () => setICloudDownloadEnabledThunk(true)],
      ['turns off downloading from iCloud', () => setICloudDownloadEnabledThunk(false)],
      ['refreshes', () => forceRefreshThunk()],
    ])(
      'when the user %s with the backup paused, then the released assets count again as left to upload',
      async (_, thunk) => {
        const store = makeBackupStore({
          isPaused: true,
          syncStatus: 'paused',
          sessionTotalAssets: 10,
          sessionUploadedAssets: 2,
          sessionBlockedAssets: 5,
        });

        await store.dispatch(thunk() as never);

        expect(store.getState().photos).toMatchObject({
          sessionTotalAssets: 10,
          sessionUploadedAssets: 2,
          sessionBlockedAssets: 0,
        });
      },
    );

    test('when space is freed with the backup paused, then the released assets count again as left to upload', async () => {
      const store = makeBackupStore({
        isPaused: true,
        syncStatus: 'paused',
        sessionTotalAssets: 10,
        sessionUploadedAssets: 2,
        sessionBlockedAssets: 5,
        deviceStorageBlockedAssetCount: 5,
        freeSpaceWhenStorageFull: FREE_SPACE_WHEN_FULL,
      });
      getFreeSpace.mockResolvedValue(FREE_SPACE_WHEN_FULL + MANY_FREED_BYTES);

      await store.dispatch(runBackupCycleThunk());

      expect(store.getState().photos).toMatchObject({ isPaused: true, sessionBlockedAssets: 0 });
    });

    test('when space is freed after an asset did not fit, then the free space is the one there was when it failed', async () => {
      const store = makeBackupStore();
      arrangePendingAsset();
      let countAfterFailing: number | undefined;
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _bucket, callbacks) => {
        await callbacks.onAssetError?.('a1', new DeviceStorageFullError('a1'));
        countAfterFailing = store.getState().photos.deviceStorageBlockedAssetCount;
        getFreeSpace.mockResolvedValue(FREE_SPACE_WHEN_FULL + MANY_FREED_BYTES);
        await callbacks.onAssetError?.('a2', new DeviceStorageFullError('a2'));
      });

      await store.dispatch(runUploadThunk());

      expect(countAfterFailing).toBe(1);
      expect(store.getState().photos).toMatchObject({
        deviceStorageBlockedAssetCount: 2,
        freeSpaceWhenStorageFull: FREE_SPACE_WHEN_FULL,
      });
    });

    test('when a burst or a Live Photo does not fit, then the free space is recorded', async () => {
      for (const mockRetry of [mockRetryIncompleteBursts, mockRetryIncompleteLivePhotos]) {
        const store = makeBackupStore();
        arrangePendingAsset();
        mockPhotosLocalDB.getIncompleteLivePhotos.mockResolvedValueOnce([
          { assetId: 'live-1', pairedVideoRemoteFileId: null, fileName: null, creationTime: 1, modificationTime: 1 },
        ]);
        await store.dispatch(runUploadThunk());
        const { onBurstBlocked, onLivePhotoBlocked } = mockRetry.mock.lastCall[0];

        await (onBurstBlocked ?? onLivePhotoBlocked)('device_storage');

        expect(store.getState().photos.freeSpaceWhenStorageFull).toBe(FREE_SPACE_WHEN_FULL);
      }
    });

    test('when space is freed and the assets on hold are being retried, then they no longer count as on hold', async () => {
      blockedCount = 3;
      getFreeSpace.mockResolvedValue(FREE_SPACE_WHEN_FULL + MANY_FREED_BYTES);
      const store = makeBackupStore({
        deviceStorageBlockedAssetCount: 3,
        freeSpaceWhenStorageFull: FREE_SPACE_WHEN_FULL,
      });
      const pendingAsset = {
        assetId: 'a1',
        status: 'pending' as const,
        remoteFileId: null,
        pairedVideoRemoteFileId: null,
        isBurst: false,
        burstMemberCount: null,
      };
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([pendingAsset]).mockResolvedValueOnce([pendingAsset]);
      let countDuringUpload: number | undefined;
      mockUploadQueue.start.mockImplementationOnce(async () => {
        countDuringUpload = store.getState().photos.deviceStorageBlockedAssetCount;
      });

      await store.dispatch(runBackupCycleThunk());

      expect(countDuringUpload).toBe(0);
      expect(store.getState().photos.deviceStorageBlockedAssetCount).toBe(0);
    });

    test('when downloading is turned off while an asset is being read, then that asset is not put on hold', async () => {
      const store = makeBackupStore();
      arrangePendingAsset();
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _bucket, callbacks) => {
        store.dispatch(photosSlice.actions.setICloudDownloadEnabled(false));
        await callbacks.onAssetError?.('a1', new DeviceStorageFullError('a1'));
      });

      await store.dispatch(runUploadThunk());

      expect(mockPhotosLocalDB.markUploadBlocked).not.toHaveBeenCalled();
      expect(mockPhotosLocalDB.markError).not.toHaveBeenCalled();
    });

    test.each([
      ['enough space was freed', MANY_FREED_BYTES, 0],
      ['hardly any space was freed', FEW_FREED_BYTES, 3],
    ])(
      'when a backup starts and %s, then the assets on hold are retried only if it is worth it',
      async (_, freedBytes, expectedCount) => {
        blockedCount = 3;
        getFreeSpace.mockResolvedValue(FREE_SPACE_WHEN_FULL + freedBytes);
        const store = makeBackupStore({
          deviceStorageBlockedAssetCount: 3,
          freeSpaceWhenStorageFull: FREE_SPACE_WHEN_FULL,
        });

        await store.dispatch(runBackupCycleThunk());

        expect(store.getState().photos.deviceStorageBlockedAssetCount).toBe(expectedCount);
      },
    );

    test('when the free space cannot be read, then the backup still runs', async () => {
      getFreeSpace.mockRejectedValue(new Error('no file system info'));
      const store = makeBackupStore({ deviceStorageBlockedAssetCount: 3 });

      await store.dispatch(runBackupCycleThunk());

      expect(mockScanner.scanAll).toHaveBeenCalled();
    });

    test.each([
      ['refreshes', forceRefreshThunk],
      ['resumes the backup', resumeBackupThunk],
    ])('when the user %s, then the assets on hold are released', async (_, thunk) => {
      const store = makeBackupStore();

      await store.dispatch(thunk());
      await flushAsyncWork();

      expect(mockPhotosLocalDB.clearUploadBlocks).toHaveBeenCalledWith('device_storage');
    });

    test('when the user refreshes with the backup paused, then the released assets no longer count as on hold', async () => {
      blockedCount = 3;
      const store = makeBackupStore({ deviceStorageBlockedAssetCount: 3, isPaused: true });
      arrangePendingAsset();

      await store.dispatch(forceRefreshThunk());

      expect(store.getState().photos.deviceStorageBlockedAssetCount).toBe(0);
    });

    test('when the user resumes the backup, then the released assets stop counting as on hold before it starts', async () => {
      blockedCount = 3;
      const store = makeBackupStore({ deviceStorageBlockedAssetCount: 3, isPaused: true });
      let countDuringScan: number | undefined;
      mockScanner.scanAll.mockImplementationOnce(async () => {
        countDuringScan = store.getState().photos.deviceStorageBlockedAssetCount;
        return [];
      });

      await store.dispatch(resumeBackupThunk());
      await flushAsyncWork();

      expect(countDuringScan).toBe(0);
    });

    test('when the user uploads by hand the asset that did not fit, then it no longer counts as on hold', async () => {
      const store = makeBackupStore({ deviceStorageBlockedAssetCount: 1 });
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1' }] as never);

      await store.dispatch(uploadAssetsManuallyThunk({ assetIds: ['a1'], signal: new AbortController().signal }));

      expect(store.getState().photos.deviceStorageBlockedAssetCount).toBe(0);
    });

    test('when another asset does not fit, then a banner that was closed can be shown again', async () => {
      const store = makeBackupStore({ isDeviceStorageBannerDismissed: true });
      arrangePendingAsset();
      failForLackOfSpace();

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.isDeviceStorageBannerDismissed).toBe(false);
    });

    test('when a backup ends and no other asset ran out of space, then the banner stays closed', async () => {
      blockedCount = 2;
      const store = makeBackupStore({ isDeviceStorageBannerDismissed: true });
      arrangePendingAsset();

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos).toMatchObject({
        deviceStorageBlockedAssetCount: 2,
        isDeviceStorageBannerDismissed: true,
      });
    });

    test.each([
      ['refreshes', forceRefreshThunk],
      ['resumes the backup', resumeBackupThunk],
    ])('when the user %s, then a banner that was closed can be shown again', async (_, thunk) => {
      const store = makeBackupStore({ isDeviceStorageBannerDismissed: true });

      await store.dispatch(thunk());
      await flushAsyncWork();

      expect(store.getState().photos.isDeviceStorageBannerDismissed).toBe(false);
    });

    test('when the user uploads by hand an asset that still does not fit, then the banner can be shown again', async () => {
      blockedCount = 1;
      const store = makeBackupStore({ isDeviceStorageBannerDismissed: true });
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1' }] as never);
      mockPhotosLocalDB.markUploadBlocked.mockResolvedValue(undefined);
      failForLackOfSpace();

      await store.dispatch(uploadAssetsManuallyThunk({ assetIds: ['a1'], signal: new AbortController().signal }));

      expect(store.getState().photos).toMatchObject({
        deviceStorageBlockedAssetCount: 1,
        isDeviceStorageBannerDismissed: false,
      });
    });

    test('when the app starts or downloading is turned off, then the assets on hold for lack of space are released', async () => {
      await makeStore().dispatch(hydratePhotosStateThunk());
      expect(mockPhotosLocalDB.clearUploadBlocks).toHaveBeenCalledWith('device_storage');

      mockPhotosLocalDB.clearUploadBlocks.mockClear();
      await makeBackupStore().dispatch(setICloudDownloadEnabledThunk(false));
      expect(mockPhotosLocalDB.clearUploadBlocks).toHaveBeenCalledWith('device_storage');
    });
  });

  describe('pausing backup', () => {
    test('when the user pauses the backup, then is paused flag persists and sync status becomes pausing', async () => {
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted', syncStatus: 'uploading' }),
      );

      await store.dispatch(pauseBackupThunk());

      expect(store.getState().photos.isPaused).toBe(true);
      expect(store.getState().photos.syncStatus).toBe('pausing');

      const persisted = getPersistedState();
      expect(persisted.isPaused).toBe(true);
    });

    test('when the user pauses the backup, then volatile state such as sync status is not included in the persisted payload', async () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));

      await store.dispatch(pauseBackupThunk());

      const persisted = getPersistedState();
      expect(persisted).not.toHaveProperty('syncStatus');
      expect(persisted).not.toHaveProperty('isFetchingCloudHistory');
      expect(persisted).not.toHaveProperty('uploadingAssetIds');
      expect(persisted).not.toHaveProperty('uploadProgressById');
      expect(persisted).not.toHaveProperty('sessionCompletedAssetIds');
    });

    test('when the user pauses the backup, then in flight uploads are aborted via the upload queue', async () => {
      jest.spyOn(mockUploadQueue, 'abortAll');
      const store = makeStore();
      store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));

      await store.dispatch(pauseBackupThunk());

      expect(mockUploadQueue.abortAll).toHaveBeenCalledTimes(1);
    });
  });

  describe('resuming backup', () => {
    test('when the user resumes the backup, then is paused flag clears and the backup cycle is dispatched', async () => {
      mockPhotoDeviceManager.ensureDeviceFolder.mockResolvedValue({
        deviceId: 'device-id',
        plainName: 'Device',
        bucket: 'mock-photos-bucket',
      });
      mockPermissionService.getStatus.mockResolvedValue('granted');

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          isPaused: true,
          syncStatus: 'paused',
        }),
      );

      await store.dispatch(resumeBackupThunk());

      expect(store.getState().photos.isPaused).toBe(false);

      const persisted = getPersistedState();
      expect(persisted.isPaused).toBe(false);
    });
  });

  describe('upload execution', () => {
    const quotaError = { message: 'Request failed with status code 420', name: 'Error', status: 420 } as Error & {
      status: number;
    };

    test('when the upload loop finishes while paused, then sync status remains paused', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        // Simulate pause being set mid-upload
        store.dispatch(photosSlice.actions.setIsPaused(true));
        await callbacks.onAssetDone?.('a1', { photoUuid: 'remote-1' }, Date.now());
      });

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.syncStatus).toBe('paused');
    });

    test('when an asset fails with abort error, then it is not marked as errored in the local database', async () => {
      const abortError = new AbortError();
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        await callbacks.onAssetError?.('a1', abortError);
      });

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(mockPhotosLocalDB.markError).not.toHaveBeenCalled();
    });

    test('when an asset fails with a quota exceeded error from the backend, then the backup is paused and the asset is not marked as failed in the database', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        await callbacks.onAssetError?.('a1', quotaError);
      });

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.syncStatus).toBe('paused');
      expect(store.getState().photos.disabledReason).toBe('quota-exceeded');
      expect(mockPhotosLocalDB.markError).not.toHaveBeenCalled();
    });

    test('when an asset fails with a quota exceeded error from the backend, then the upload queue is aborted to prevent further attempts', async () => {
      jest.spyOn(mockUploadQueue, 'abortAll');
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        await callbacks.onAssetError?.('a1', quotaError);
      });

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(mockUploadQueue.abortAll).toHaveBeenCalledTimes(1);
    });

    test('when an asset fails with a quota exceeded error from the backend, then the backup cycle is not restarted', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        await callbacks.onAssetError?.('a1', quotaError);
      });
      const remainingAssets = Array.from({ length: 5 }, (_, i) => ({ assetId: `asset-${i}`, status: 'pending' }));
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce(remainingAssets as never);

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(mockScanner.scanAll).not.toHaveBeenCalled();
    });

    test('when available storage is zero, then the upload is paused and the storage full reason is set', async () => {
      mockStorageSelectors.availableStorage.mockReturnValueOnce(0);

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(mockPhotosLocalDB.getPendingAssets).not.toHaveBeenCalled();
      expect(store.getState().photos.syncStatus).toBe('paused');
      expect(store.getState().photos.disabledReason).toBe('quota-exceeded');
    });

    test('when available storage is negative, then the upload is paused and the storage full reason is set', async () => {
      mockStorageSelectors.availableStorage.mockReturnValueOnce(-100);

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.syncStatus).toBe('paused');
      expect(store.getState().photos.disabledReason).toBe('quota-exceeded');
    });

    test('when available storage is positive, then the storage full reason is cleared and the upload proceeds', async () => {
      mockStorageSelectors.availableStorage.mockReturnValueOnce(500_000_000);
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([]);

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          disabledReason: 'quota-exceeded',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.disabledReason).toBeNull();
    });

    test('when there is no network connection at the start of the upload, then the sync status is set to paused with no connection', async () => {
      (networkMonitorService.getNetworkStateAsync as jest.Mock).mockResolvedValueOnce({
        type: NetworkStateType.NONE,
        isConnected: false,
        isInternetReachable: false,
      });

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.syncStatus).toBe('paused-no-connection');
      expect(mockUploadQueue.start).not.toHaveBeenCalled();
    });

    test('when a failed edit re-upload is retried as an error-status asset, then the retry replaces the existing remote file instead of uploading a new one', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([
        {
          assetId: 'a1',
          status: 'error',
          remoteFileId: 'pre-edit-remote-uuid',
          isBurst: false,
          burstMemberCount: null,
        },
      ] as never);
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1', modificationTime: Date.now() }] as never);

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(mockUploadQueue.start).toHaveBeenCalled();
      const [jobs] = mockUploadQueue.start.mock.calls[0];
      expect(jobs).toEqual([
        { asset: { id: 'a1', modificationTime: expect.any(Number) }, existingRemoteFileId: 'pre-edit-remote-uuid' },
      ]);
    });

    test('when an edited Live Photo with its video already in Drive is pending, then both the photo and the video are queued to be overwritten', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([
        {
          assetId: 'a1',
          status: 'pending_edit',
          remoteFileId: 'photo-remote-uuid',
          pairedVideoRemoteFileId: 'video-remote-uuid',
          isBurst: false,
          burstMemberCount: null,
        },
      ] as never);
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1', modificationTime: Date.now() }] as never);

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );

      await store.dispatch(runUploadThunk());

      const [jobs] = mockUploadQueue.start.mock.calls[0];
      expect(jobs).toEqual([
        {
          asset: { id: 'a1', modificationTime: expect.any(Number) },
          existingRemoteFileId: 'photo-remote-uuid',
          existingPairedVideoRemoteFileId: 'video-remote-uuid',
        },
      ]);
    });

    test('when a pending asset that never had a remote file is retried after an error, then it is uploaded as a new file', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([
        { assetId: 'a1', status: 'error', remoteFileId: null, isBurst: false, burstMemberCount: null },
      ] as never);
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1', modificationTime: Date.now() }] as never);

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(mockUploadQueue.start).toHaveBeenCalled();
      const [jobs] = mockUploadQueue.start.mock.calls[0];
      expect(jobs).toEqual([{ asset: { id: 'a1', modificationTime: expect.any(Number) } }]);
      expect(jobs[0].existingRemoteFileId).toBeUndefined();
    });

    test('when the network connection drops during an upload, then the upload is aborted and the sync status is set to paused with no connection', async () => {
      jest.spyOn(mockUploadQueue, 'abortAll');
      let networkListener: ((state: NetworkState) => void) | null = null;
      (networkMonitorService.subscribe as jest.Mock).mockImplementationOnce((listener) => {
        networkListener = listener;
        return jest.fn();
      });
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      mockUploadQueue.start.mockImplementationOnce(async () => {
        networkListener?.({ type: NetworkStateType.NONE, isConnected: false, isInternetReachable: false });
      });

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.syncStatus).toBe('paused-no-connection');
      expect(mockUploadQueue.abortAll).toHaveBeenCalled();
    });

    test('when the backup is paused during the burst retry pass, then the cycle signal is aborted and the status ends as paused', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValue([{ assetId: 'a1', status: 'pending' }] as never);
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );
      let burstPassSignal: AbortSignal | undefined;
      mockRetryIncompleteBursts.mockImplementationOnce(async ({ signal }: { signal?: AbortSignal }) => {
        burstPassSignal = signal;
        await store.dispatch(pauseBackupThunk());
        return 0;
      });

      await store.dispatch(runUploadThunk());

      expect(burstPassSignal?.aborted).toBe(true);
      expect(store.getState().photos.syncStatus).toBe('paused');
    });

    test('when the connection is lost during the burst retry pass, then the cycle signal is aborted and the no connection state is kept', async () => {
      let networkListener: ((state: NetworkState) => void) | null = null;
      (networkMonitorService.subscribe as jest.Mock).mockImplementationOnce((listener) => {
        networkListener = listener;
        return jest.fn();
      });
      mockPhotosLocalDB.getPendingAssets.mockResolvedValue([{ assetId: 'a1', status: 'pending' }] as never);
      let burstPassSignal: AbortSignal | undefined;
      mockRetryIncompleteBursts.mockImplementationOnce(async ({ signal }: { signal?: AbortSignal }) => {
        burstPassSignal = signal;
        networkListener?.({ type: NetworkStateType.NONE, isConnected: false, isInternetReachable: false });
        return 0;
      });

      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(burstPassSignal?.aborted).toBe(true);
      expect(store.getState().photos.syncStatus).toBe('paused-no-connection');
    });

    test('when the backup is paused just before the queue would start, then the cycle signal is aborted and the status ends as paused', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValue([{ assetId: 'a1', status: 'pending' }] as never);
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );
      mockScanner.getAssetsByIds.mockImplementationOnce(async () => {
        await store.dispatch(pauseBackupThunk());
        return [];
      });

      await store.dispatch(runUploadThunk());

      const cycleSignal = mockUploadQueue.beginCycle.mock.results[0].value as AbortSignal;
      expect(cycleSignal.aborted).toBe(true);
      expect(store.getState().photos.syncStatus).toBe('paused');
    });

    test('when only permanently failing bursts remain after a cycle with no progress, then the backup cycle is not restarted', async () => {
      mockPhotosLocalDB.getIncompleteBurstAssets.mockResolvedValue([{ assetId: 'b1' }] as never);
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );

      await store.dispatch(runUploadThunk());
      await flushAsyncWork();

      expect(store.getState().photos.syncStatus).toBe('synced');
      expect(mockPhotoDeviceManager.ensureDeviceFolder).not.toHaveBeenCalled();
    });

    test('when work remains after a cycle that made progress, then the backup cycle is restarted', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValue([{ assetId: 'a1', status: 'pending' }] as never);
      mockScanner.getAssetsByIds.mockResolvedValue([{ id: 'a1', modificationTime: 1 }] as never);
      mockUploadQueue.start.mockImplementationOnce(async (jobs, deviceId, bucket, callbacks) => {
        await callbacks.onAssetDone?.('a1', { photoUuid: 'u1' } as never, 1);
      });
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );

      await store.dispatch(runUploadThunk());
      await flushAsyncWork();

      expect(mockPhotoDeviceManager.ensureDeviceFolder).toHaveBeenCalled();
    });

    test('when an upload cycle finishes assets, then the sync manifest is uploaded for that device', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValue([{ assetId: 'a1', status: 'pending' }] as never);
      mockScanner.getAssetsByIds.mockResolvedValue([{ id: 'a1', modificationTime: 1 }] as never);
      mockUploadQueue.start.mockImplementationOnce(async (jobs, deviceId, bucket, callbacks) => {
        await callbacks.onAssetDone?.('a1', { photoUuid: 'u1' } as never, 1);
      });
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );

      await store.dispatch(runUploadThunk());
      await flushAsyncWork();

      expect(mockPhotoSyncManifestService.uploadManifest).toHaveBeenCalledWith('device-1', 'photos-bucket-1');
    });

    test('when an upload cycle finishes with nothing uploaded, then the sync manifest is not touched', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValue([]);
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );

      await store.dispatch(runUploadThunk());
      await flushAsyncWork();

      expect(mockPhotoSyncManifestService.uploadManifest).not.toHaveBeenCalled();
    });

    test('when an upload cycle is already running, then a second upload request is ignored', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValue([{ assetId: 'a1', status: 'pending' }] as never);
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );
      mockUploadQueue.start.mockImplementationOnce(async () => {
        await store.dispatch(runUploadThunk({ bypassEnabled: true }));
      });

      await store.dispatch(runUploadThunk());

      expect(mockUploadQueue.beginCycle).toHaveBeenCalledTimes(1);
    });

    test('when an upload request is ignored because another cycle is already running, then sync status reflects the upload in progress instead of whatever discovery left behind', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValue([{ assetId: 'a1', status: 'pending' }] as never);
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );
      // Simulate discovery having just finished and left sync status at 'idle', while some other
      // chain's upload cycle is genuinely still running in the background.
      actualUploadQueue.beginCycle();
      store.dispatch(photosSlice.actions.setSyncStatus('idle'));

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.syncStatus).toBe('uploading');
      expect(mockUploadQueue.beginCycle).not.toHaveBeenCalled();
    });

    test('when the connection comes back while the backup is waiting for network, then the backup cycle resumes automatically', async () => {
      const store = makeStore();
      await store.dispatch(hydratePhotosStateThunk());
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-only',
          syncStatus: 'paused-no-wifi',
        }),
      );
      const [recoveryListener] = (networkMonitorService.subscribe as jest.Mock).mock.calls[0] as [
        (state: NetworkState) => void,
      ];

      recoveryListener({ type: NetworkStateType.WIFI, isConnected: true, isInternetReachable: true });
      await flushAsyncWork();

      expect(mockPhotoDeviceManager.ensureDeviceFolder).toHaveBeenCalled();
    });

    test('when the network comes back but the user paused the backup manually, then the backup does not resume', async () => {
      const store = makeStore();
      await store.dispatch(hydratePhotosStateThunk());
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-only',
          syncStatus: 'paused-no-wifi',
          isPaused: true,
        }),
      );
      const [recoveryListener] = (networkMonitorService.subscribe as jest.Mock).mock.calls[0] as [
        (state: NetworkState) => void,
      ];

      recoveryListener({ type: NetworkStateType.WIFI, isConnected: true, isInternetReachable: true });
      await flushAsyncWork();

      expect(mockPhotoDeviceManager.ensureDeviceFolder).not.toHaveBeenCalled();
    });

    test('when only incomplete bursts remain, then a normal backup cycle retries them', async () => {
      mockPhotosLocalDB.getIncompleteBurstAssets.mockResolvedValue([{ assetId: 'b1' }] as never);
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
        }),
      );

      await store.dispatch(runBackupCycleThunk());
      await flushAsyncWork();

      expect(mockRetryIncompleteBursts).toHaveBeenCalled();
    });

    test('when retrying the incomplete bursts fails unexpectedly, then the new photos are still uploaded and the cycle finishes', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      mockScanner.getAssetsByIds.mockResolvedValue([{ id: 'a1', modificationTime: 1 }] as never);
      mockRetryIncompleteBursts.mockRejectedValueOnce(new Error('burst retry failed'));
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );

      await store.dispatch(runUploadThunk());

      expect(mockUploadQueue.start).toHaveBeenCalledWith(
        [expect.objectContaining({ asset: expect.objectContaining({ id: 'a1' }) })],
        'device-1',
        'photos-bucket-1',
        expect.any(Object),
      );
      expect(store.getState().photos.syncStatus).toBe('synced');
    });

    test('when retrying the incomplete bursts fails after backup is paused, then backup stays paused', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValue([{ assetId: 'a1', status: 'pending' }] as never);
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
          networkCondition: 'wifi-and-data',
        }),
      );
      mockRetryIncompleteBursts.mockImplementationOnce(async () => {
        await store.dispatch(pauseBackupThunk());
        throw new Error('burst retry failed');
      });

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.isPaused).toBe(true);
      expect(store.getState().photos.syncStatus).toBe('paused');
    });

    describe('Live Photos whose video is missing or outdated in Drive', () => {
      const makeUploadReadyStore = () => {
        const store = makeStore();
        store.dispatch(
          photosSlice.actions.setState({
            enabled: true,
            permissionStatus: 'granted',
            deviceId: 'device-1',
            photosBucket: 'photos-bucket-1',
            networkCondition: 'wifi-and-data',
          }),
        );
        return store;
      };

      test('when the only pending work is a Live Photo missing its video, then a normal backup cycle retries it', async () => {
        mockPhotosLocalDB.getIncompleteLivePhotos.mockResolvedValue([{ assetId: 'live-1' }] as never);
        const store = makeStore();
        store.dispatch(photosSlice.actions.setState({ enabled: true, permissionStatus: 'granted' }));

        await store.dispatch(runBackupCycleThunk());
        await flushAsyncWork();

        expect(mockRetryIncompleteLivePhotos).toHaveBeenCalled();
      });

      test('when there are new photos and Live Photo videos to retry, then the videos are retried after the new photos', async () => {
        mockPhotosLocalDB.getIncompleteLivePhotos.mockResolvedValue([{ assetId: 'live-1' }] as never);
        mockPhotosLocalDB.getPendingAssets.mockResolvedValue([{ assetId: 'a1', status: 'pending' }] as never);
        mockScanner.getAssetsByIds.mockResolvedValue([{ id: 'a1', modificationTime: 1 }] as never);

        await makeUploadReadyStore().dispatch(runUploadThunk());

        const queueCallOrder = mockUploadQueue.start.mock.invocationCallOrder[0];
        const retryCallOrder = mockRetryIncompleteLivePhotos.mock.invocationCallOrder[0];
        expect(queueCallOrder).toBeLessThan(retryCallOrder);
      });

      test('when the videos are retried, then only the Live Photos counted at the start of the cycle are retried', async () => {
        mockPhotosLocalDB.getIncompleteLivePhotos.mockResolvedValueOnce([{ assetId: 'live-1' }] as never);
        mockPhotosLocalDB.getIncompleteLivePhotos.mockResolvedValue([
          { assetId: 'live-1' },
          { assetId: 'live-2' },
        ] as never);

        await makeUploadReadyStore().dispatch(runUploadThunk());

        expect(mockRetryIncompleteLivePhotos).toHaveBeenCalledWith(
          expect.objectContaining({ incompleteLivePhotos: [{ assetId: 'live-1' }] }),
        );
      });

      test('when a Live Photo video is retried, then it counts toward this session but not as a newly backed-up photo', async () => {
        mockPhotosLocalDB.getIncompleteLivePhotos
          .mockResolvedValueOnce([{ assetId: 'live-1' }] as never)
          .mockResolvedValue([] as never);
        mockRetryIncompleteLivePhotos.mockResolvedValue({ completedCount: 1, isQuotaExceeded: false });
        const store = makeUploadReadyStore();
        const totalAssetsUploadedBefore = store.getState().photos.totalAssetsUploaded;

        await store.dispatch(runUploadThunk());

        expect(store.getState().photos.sessionUploadedAssets).toBe(1);
        expect(store.getState().photos.totalAssetsUploaded).toBe(totalAssetsUploadedBefore);
      });

      test('when the storage quota is exceeded while retrying a video, then backup pauses for lack of space', async () => {
        mockPhotosLocalDB.getIncompleteLivePhotos.mockResolvedValue([{ assetId: 'live-1' }] as never);
        mockRetryIncompleteLivePhotos.mockResolvedValue({ completedCount: 0, isQuotaExceeded: true });
        const store = makeUploadReadyStore();

        await store.dispatch(runUploadThunk());

        expect(store.getState().photos.disabledReason).toBe('quota-exceeded');
      });

      test('when backup is paused before the videos are retried, then no video is retried', async () => {
        mockPhotosLocalDB.getIncompleteLivePhotos.mockResolvedValue([{ assetId: 'live-1' }] as never);
        const store = makeUploadReadyStore();
        mockUploadQueue.start.mockImplementationOnce(async () => {
          await store.dispatch(pauseBackupThunk());
        });

        await store.dispatch(runUploadThunk());

        expect(mockRetryIncompleteLivePhotos).not.toHaveBeenCalled();
      });

      test('when a retried video is uploaded, then the cached copies of the older video are deleted and a running read of its month is repeated', async () => {
        mockPhotosLocalDB.getIncompleteLivePhotos
          .mockResolvedValueOnce([{ assetId: 'live-1' }] as never)
          .mockResolvedValue([] as never);
        mockRetryIncompleteLivePhotos.mockImplementationOnce(async ({ onPairedVideoUploaded }) => {
          await onPairedVideoUploaded({ creationTime: 1000, previousPairedVideoUuid: 'old-video-uuid' });
          return { completedCount: 1, isQuotaExceeded: false };
        });

        await makeUploadReadyStore().dispatch(runUploadThunk());

        expect(mockEvictCachedPairedVideo).toHaveBeenCalledTimes(1);
        expect(mockEvictCachedPairedVideo).toHaveBeenCalledWith('old-video-uuid');
        expect(mockCloudBrowser.rerunMonthBackfillIfInFlight).toHaveBeenCalledWith(
          expect.any(String),
          1000,
          'after Live Photo video upload',
        );
      });

      test('when a retried video is uploaded for a Live Photo that had no video, then nothing is deleted from the cache and a running read of its month is still repeated', async () => {
        mockPhotosLocalDB.getIncompleteLivePhotos
          .mockResolvedValueOnce([{ assetId: 'live-1' }] as never)
          .mockResolvedValue([] as never);
        mockRetryIncompleteLivePhotos.mockImplementationOnce(async ({ onPairedVideoUploaded }) => {
          await onPairedVideoUploaded({ creationTime: 1000, previousPairedVideoUuid: null });
          return { completedCount: 1, isQuotaExceeded: false };
        });

        await makeUploadReadyStore().dispatch(runUploadThunk());

        expect(mockEvictCachedPairedVideo).not.toHaveBeenCalled();
        expect(mockCloudBrowser.rerunMonthBackfillIfInFlight).toHaveBeenCalledWith(
          expect.any(String),
          1000,
          'after Live Photo video upload',
        );
      });

      test('when retrying the Live Photo videos fails unexpectedly, then the backup cycle still finishes and uploads the manifest', async () => {
        mockPhotosLocalDB.getIncompleteLivePhotos
          .mockResolvedValueOnce([{ assetId: 'live-1' }] as never)
          .mockResolvedValue([] as never);
        mockPhotosLocalDB.getPendingAssets
          .mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never)
          .mockResolvedValue([] as never);
        mockScanner.getAssetsByIds.mockResolvedValue([{ id: 'a1', modificationTime: 1 }] as never);
        const store = makeUploadReadyStore();
        mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
          store.dispatch(photosSlice.actions.setAssetUploadProgress({ assetId: 'a2', progress: 0.5 }));
          await callbacks.onAssetDone?.('a1', { photoUuid: 'u1' } as never, 1);
        });
        mockRetryIncompleteLivePhotos.mockRejectedValueOnce(new Error('video retry failed'));

        await store.dispatch(runUploadThunk());

        expect(mockRetryIncompleteLivePhotos).toHaveBeenCalled();
        expect(store.getState().photos.syncStatus).toBe('synced');
        expect(store.getState().photos.uploadProgressById).toEqual({});
        expect(mockPhotoSyncManifestService.uploadManifest).toHaveBeenCalledWith('device-1', 'photos-bucket-1');
      });
    });
  });

  describe('upload progress', () => {
    const makeUploadReadyStore = () => {
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );
      return store;
    };

    test('when progress is reported for an asset, then it is stored under that asset', () => {
      const store = makeStore();

      store.dispatch(photosSlice.actions.setAssetUploadProgress({ assetId: 'a1', progress: 0.5 }));
      store.dispatch(photosSlice.actions.setAssetUploadProgress({ assetId: 'a2', progress: 0.25 }));

      expect(store.getState().photos.uploadProgressById).toEqual({ a1: 0.5, a2: 0.25 });
    });

    test('when an asset stops uploading, then its progress entry is removed', () => {
      const store = makeStore();
      store.dispatch(photosSlice.actions.addUploadingAssetId('a1'));
      store.dispatch(photosSlice.actions.setAssetUploadProgress({ assetId: 'a1', progress: 0.7 }));

      store.dispatch(photosSlice.actions.removeUploadingAssetId('a1'));

      expect(store.getState().photos.uploadProgressById).toEqual({});
    });

    test('when two progress reports fall within the same step, then only the first one is stored', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      let progressDuringUpload: number | undefined;
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        callbacks.onAssetProgress?.('a1', 0.011);
        callbacks.onAssetProgress?.('a1', 0.019);
        progressDuringUpload = store.getState().photos.uploadProgressById['a1'];
      });
      const store = makeUploadReadyStore();

      await store.dispatch(runUploadThunk());

      expect(progressDuringUpload).toBe(0.011);
    });

    test('when progress crosses a step boundary, then the new value is stored', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      let progressDuringUpload: number | undefined;
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        callbacks.onAssetProgress?.('a1', 0.011);
        callbacks.onAssetProgress?.('a1', 0.05);
        progressDuringUpload = store.getState().photos.uploadProgressById['a1'];
      });
      const store = makeUploadReadyStore();

      await store.dispatch(runUploadThunk());

      expect(progressDuringUpload).toBe(0.05);
    });

    test('when an asset finishes uploading, then its progress entry is removed', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      let progressAfterDone: number | undefined;
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        callbacks.onAssetStart?.('a1');
        callbacks.onAssetProgress?.('a1', 0.5);
        await callbacks.onAssetDone?.('a1', { photoUuid: 'remote-1' }, Date.now());
        progressAfterDone = store.getState().photos.uploadProgressById['a1'];
      });
      const store = makeUploadReadyStore();

      await store.dispatch(runUploadThunk());

      expect(progressAfterDone).toBeUndefined();
    });

    test('when the upload cycle ends, then all progress entries are cleared', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([
        { assetId: 'a1', status: 'pending' },
        { assetId: 'a2', status: 'pending' },
      ] as never);
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        callbacks.onAssetProgress?.('a1', 0.4);
        callbacks.onAssetProgress?.('a2', 0.8);
      });
      const store = makeUploadReadyStore();

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.uploadProgressById).toEqual({});
    });

    test('when an asset finishes uploading successfully, then it is added to the session completed list before the cycle ends', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      let completedDuringUpload: string[] | undefined;
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        callbacks.onAssetStart?.('a1');
        await callbacks.onAssetDone?.('a1', { photoUuid: 'remote-1' }, Date.now());
        completedDuringUpload = [...store.getState().photos.sessionCompletedAssetIds];
      });
      const store = makeUploadReadyStore();

      await store.dispatch(runUploadThunk());

      expect(completedDuringUpload).toEqual(['a1']);
    });

    test('when an asset fails to upload, then it is not added to the session completed list', async () => {
      const uploadError = Object.assign(new Error('network error'), { name: 'Error' });
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        callbacks.onAssetStart?.('a1');
        await callbacks.onAssetError?.('a1', uploadError);
      });
      const store = makeUploadReadyStore();

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.sessionCompletedAssetIds).toEqual([]);
    });

    test('when the upload cycle ends, then the session completed list is cleared', async () => {
      mockPhotosLocalDB.getPendingAssets.mockResolvedValueOnce([{ assetId: 'a1', status: 'pending' }] as never);
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        callbacks.onAssetStart?.('a1');
        await callbacks.onAssetDone?.('a1', { photoUuid: 'remote-1' }, Date.now());
      });
      const store = makeUploadReadyStore();
      store.dispatch(photosSlice.actions.markAssetUploadCompleted('a1'));

      await store.dispatch(runUploadThunk());

      expect(store.getState().photos.sessionCompletedAssetIds).toEqual([]);
    });
  });

  describe('uploadAssetsManuallyThunk', () => {
    const makeSignal = () => new AbortController().signal;

    const makeReadyStore = () => {
      const store = makeStore();
      store.dispatch(
        photosSlice.actions.setState({
          enabled: true,
          permissionStatus: 'granted',
          deviceId: 'device-1',
          photosBucket: 'photos-bucket-1',
        }),
      );
      return store;
    };

    test('when the upload succeeds, then the asset is marked synced and removed from the uploading set', async () => {
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1' }] as never);
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        callbacks.onAssetStart?.('a1');
        await callbacks.onAssetDone?.('a1', { photoUuid: 'remote-1' }, 12345);
      });
      const store = makeReadyStore();

      await store.dispatch(uploadAssetsManuallyThunk({ assetIds: ['a1'], signal: makeSignal() })).unwrap();

      expect(mockPhotosLocalDB.markSynced).toHaveBeenCalledWith('a1', 'remote-1', 12345, {
        thumbnailBucketId: undefined,
        thumbnailBucketFile: undefined,
        thumbnailType: undefined,
        contentFileId: undefined,
        bucket: undefined,
      });
      expect(store.getState().photos.uploadingAssetIds).toEqual([]);
      expect(mockPhotosLocalDB.markPendingBulk).not.toHaveBeenCalled();
    });

    test('when the upload succeeds, then the asset is not added to sessionCompletedAssetIds', async () => {
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1' }] as never);
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        await callbacks.onAssetDone?.('a1', { photoUuid: 'remote-1' }, 12345);
      });
      const store = makeReadyStore();

      await store.dispatch(uploadAssetsManuallyThunk({ assetIds: ['a1'], signal: makeSignal() })).unwrap();

      expect(store.getState().photos.sessionCompletedAssetIds).toEqual([]);
    });

    test('when the upload fails, then the asset is marked errored and the thunk rejects', async () => {
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1' }] as never);
      const uploadError = Object.assign(new Error('network error'), { name: 'Error' });
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        await callbacks.onAssetError?.('a1', uploadError);
      });
      const store = makeReadyStore();

      await expect(
        store.dispatch(uploadAssetsManuallyThunk({ assetIds: ['a1'], signal: makeSignal() })).unwrap(),
      ).rejects.toMatchObject({ message: 'network error' });

      expect(mockPhotosLocalDB.markError).toHaveBeenCalledWith('a1', 'network error');
    });

    test('when wifi-only is enabled and the device is on cellular, then the upload is blocked and the queue never starts', async () => {
      (networkMonitorService.getNetworkStateAsync as jest.Mock).mockResolvedValueOnce({
        type: NetworkStateType.CELLULAR,
        isConnected: true,
        isInternetReachable: true,
      } as NetworkState);
      const store = makeReadyStore();
      store.dispatch(photosSlice.actions.setNetworkCondition('wifi-only'));

      await expect(
        store.dispatch(uploadAssetsManuallyThunk({ assetIds: ['a1'], signal: makeSignal() })).unwrap(),
      ).rejects.toBeTruthy();

      expect(mockUploadQueue.start).not.toHaveBeenCalled();
    });

    test('when available storage is exhausted, then the upload is blocked and backup is paused for quota', async () => {
      mockStorageSelectors.availableStorage.mockReturnValueOnce(0);
      const store = makeReadyStore();

      await expect(
        store.dispatch(uploadAssetsManuallyThunk({ assetIds: ['a1'], signal: makeSignal() })).unwrap(),
      ).rejects.toBeTruthy();

      expect(mockUploadQueue.start).not.toHaveBeenCalled();
      expect(store.getState().photos.disabledReason).toBe('quota-exceeded');
    });

    test('when backup is disabled, then the manual upload still runs', async () => {
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1' }] as never);
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        await callbacks.onAssetDone?.('a1', { photoUuid: 'remote-1' }, Date.now());
      });
      const store = makeReadyStore();
      store.dispatch(photosSlice.actions.setEnabled(false));

      await store.dispatch(uploadAssetsManuallyThunk({ assetIds: ['a1'], signal: makeSignal() })).unwrap();

      expect(mockUploadQueue.start).toHaveBeenCalled();
    });

    test('when the signal is already aborted, then nothing is uploaded', async () => {
      const controller = new AbortController();
      controller.abort();
      const store = makeReadyStore();

      await store.dispatch(uploadAssetsManuallyThunk({ assetIds: ['a1'], signal: controller.signal })).unwrap();

      expect(mockUploadQueue.start).not.toHaveBeenCalled();
    });

    test('when the asset upload is aborted mid-flight, then it is not marked as errored and the thunk does not reject', async () => {
      mockScanner.getAssetsByIds.mockResolvedValueOnce([{ id: 'a1' }] as never);
      const abortError = new AbortError();
      mockUploadQueue.start.mockImplementationOnce(async (_jobs, _deviceId, _photosBucket, callbacks) => {
        await callbacks.onAssetError?.('a1', abortError);
      });
      const store = makeReadyStore();

      await store.dispatch(uploadAssetsManuallyThunk({ assetIds: ['a1'], signal: makeSignal() })).unwrap();

      expect(mockPhotosLocalDB.markError).not.toHaveBeenCalled();
    });
  });
});

describe('completing the sync of a Live Photo whose video could not be uploaded', () => {
  const makeLivePhotoSyncEntry = (overrides: Record<string, unknown> = {}) =>
    ({
      assetId: 'live-1',
      status: 'pending_edit',
      remoteFileId: 'photo-remote-1',
      isLivePhoto: true,
      pairedVideoRemoteFileId: 'video-remote-1',
      pairedVideoStatus: 'synced',
      isBurst: false,
      ...overrides,
    }) as never;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('when an edited Live Photo is re-uploaded and its video fails, then it keeps the video it already had and marks it as outdated', async () => {
    mockPhotosLocalDB.getStatus.mockResolvedValueOnce(makeLivePhotoSyncEntry());

    await completeSyncForAsset('live-1', { photoUuid: 'photo-remote-1' }, 1000, 'device-1');

    expect(mockPhotosLocalDB.markSyncedLivePhoto).toHaveBeenCalledWith(
      'live-1',
      'photo-remote-1',
      1000,
      'video-remote-1',
      'outdated',
      expect.anything(),
    );
  });

  test('when an edited Live Photo that never had its video backed up is re-uploaded and the video fails again, then it is still marked as failed', async () => {
    mockPhotosLocalDB.getStatus.mockResolvedValueOnce(
      makeLivePhotoSyncEntry({ pairedVideoRemoteFileId: null, pairedVideoStatus: 'error' }),
    );

    await completeSyncForAsset('live-1', { photoUuid: 'photo-remote-1' }, 1000, 'device-1');

    expect(mockPhotosLocalDB.markSyncedLivePhoto).toHaveBeenCalledWith(
      'live-1',
      'photo-remote-1',
      1000,
      null,
      'error',
      expect.anything(),
    );
  });

  test('when an edited Live Photo had to be uploaded as a new file and its video fails, then it keeps no video', async () => {
    mockPhotosLocalDB.getStatus.mockResolvedValueOnce(makeLivePhotoSyncEntry());

    await completeSyncForAsset('live-1', { photoUuid: 'photo-remote-2' }, 1000, 'device-1');

    expect(mockPhotosLocalDB.markSyncedLivePhoto).toHaveBeenCalledWith(
      'live-1',
      'photo-remote-2',
      1000,
      null,
      'error',
      expect.anything(),
    );
  });

  test('when the video of an edited Live Photo is replaced in Drive, then its cached copy is deleted and its month is not reloaded from the cloud', async () => {
    mockPhotosLocalDB.getStatus.mockResolvedValueOnce(makeLivePhotoSyncEntry({ creationTime: 1000 }));

    await completeSyncForAsset(
      'live-1',
      { photoUuid: 'photo-remote-1', pairedVideoUuid: 'video-remote-1' },
      1000,
      'device-1',
    );

    expect(mockEvictCachedPairedVideo).toHaveBeenCalledWith('video-remote-1');
    expect(mockCloudBrowser.queueMonthBackfill).not.toHaveBeenCalled();
  });

  test('when a Live Photo is uploaded for the first time with its video, then no cached copy is deleted', async () => {
    mockPhotosLocalDB.getStatus.mockResolvedValueOnce(
      makeLivePhotoSyncEntry({
        status: 'pending',
        remoteFileId: null,
        pairedVideoRemoteFileId: null,
        pairedVideoStatus: null,
      }),
    );

    await completeSyncForAsset(
      'live-1',
      { photoUuid: 'photo-remote-1', pairedVideoUuid: 'video-remote-1' },
      1000,
      'device-1',
    );

    expect(mockEvictCachedPairedVideo).not.toHaveBeenCalled();
  });

  test('when a Live Photo is uploaded for the first time and its video fails, then it keeps no video', async () => {
    mockPhotosLocalDB.getStatus.mockResolvedValueOnce(
      makeLivePhotoSyncEntry({
        status: 'pending',
        remoteFileId: null,
        pairedVideoRemoteFileId: null,
        pairedVideoStatus: null,
      }),
    );

    await completeSyncForAsset('live-1', { photoUuid: 'photo-remote-1' }, 1000, 'device-1');

    expect(mockPhotosLocalDB.markSyncedLivePhoto).toHaveBeenCalledWith(
      'live-1',
      'photo-remote-1',
      1000,
      null,
      'error',
      expect.anything(),
    );
  });
});
