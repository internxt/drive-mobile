import { act, renderHook } from '@testing-library/react-native';
import { photosLocalDB } from 'src/services/photos/database/photosLocalDB';
import { useAppSelector } from 'src/store/hooks';
import { useCloudAssets } from './useCloudAssets';

jest.useFakeTimers();

jest.mock('src/services/photos/database/photosLocalDB', () => ({
  photosLocalDB: {
    init: jest.fn().mockResolvedValue(undefined),
    getAllCloudAssets: jest.fn(),
    getSyncedRemoteFileIds: jest.fn(),
  },
}));

jest.mock('src/store/hooks', () => ({
  useAppSelector: jest.fn(),
}));

const mockPhotosLocalDB = photosLocalDB as jest.Mocked<typeof photosLocalDB>;
const mockUseAppSelector = useAppSelector as jest.Mock;

const makeStoreState = (overrides: { cloudFetchRevision?: number } = {}) => ({
  cloudFetchRevision: overrides.cloudFetchRevision ?? 0,
});

const flushAsync = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.clearAllTimers();
  mockPhotosLocalDB.getAllCloudAssets.mockResolvedValue([]);
  mockPhotosLocalDB.getSyncedRemoteFileIds.mockResolvedValue(new Set());
  mockUseAppSelector.mockImplementation((selector: (s: { photos: ReturnType<typeof makeStoreState> }) => unknown) =>
    selector({ photos: makeStoreState() }),
  );
});

describe('useCloudAssets', () => {
  test('when the hook mounts, then cloud items are loaded from the database', async () => {
    mockPhotosLocalDB.getAllCloudAssets.mockResolvedValueOnce([
      {
        remoteFileId: 'r1',
        deviceId: 'device-1',
        folderDate: 1000,
        uploadedAt: 1000,
        isFavorite: false,
        fileName: 'photo.jpg',
        fileSize: null,
        fileId: null,
        thumbnailPath: null,
        thumbnailBucketId: null,
        thumbnailBucketFile: null,
        thumbnailType: null,
        discoveredAt: 1000,
      },
    ]);

    const { result } = renderHook(() => useCloudAssets());

    // Flush mount effect only — do not run timers so the debounce from cloudFetchRevision has not yet fired
    await act(flushAsync);

    expect(result.current.cloudItems).toHaveLength(1);
    expect(result.current.cloudItems[0].id).toBe('r1');
  });

  test('when cloud fetch revision increments, then cloud items reload from the database after debounce', async () => {
    mockPhotosLocalDB.getAllCloudAssets
      .mockResolvedValueOnce([]) // immediate mount effect
      .mockResolvedValueOnce([
        {
          remoteFileId: 'r2',
          deviceId: 'device-1',
          folderDate: 2000,
          uploadedAt: 2000,
          isFavorite: false,
          fileName: 'photo2.jpg',
          fileSize: null,
          fileId: null,
          thumbnailPath: null,
          thumbnailBucketId: null,
          thumbnailBucketFile: null,
          thumbnailType: null,
          discoveredAt: 2000,
        },
      ]);

    const { result, rerender } = renderHook(() => useCloudAssets());

    await act(flushAsync);
    expect(result.current.cloudItems).toHaveLength(0);

    mockUseAppSelector.mockImplementation((selector: (s: { photos: ReturnType<typeof makeStoreState> }) => unknown) =>
      selector({ photos: makeStoreState({ cloudFetchRevision: 1 }) }),
    );

    await act(async () => {
      rerender({});
      // Advance past the 500ms debounce, then flush the async reload
      jest.runAllTimers();
      await flushAsync();
    });

    expect(result.current.cloudItems).toHaveLength(1);
    expect(result.current.cloudItems[0].id).toBe('r2');
  });

  test('when reloadCloud is called, then cloud items reload from the database immediately', async () => {
    mockPhotosLocalDB.getAllCloudAssets
      .mockResolvedValueOnce([]) // mount
      .mockResolvedValueOnce([
        {
          remoteFileId: 'r3',
          deviceId: 'device-1',
          folderDate: 3000,
          uploadedAt: 3000,
          isFavorite: false,
          fileName: 'photo3.jpg',
          fileSize: null,
          fileId: null,
          thumbnailPath: null,
          thumbnailBucketId: null,
          thumbnailBucketFile: null,
          thumbnailType: null,
          discoveredAt: 3000,
        },
      ]);

    const { result } = renderHook(() => useCloudAssets());

    await act(flushAsync);
    expect(result.current.cloudItems).toHaveLength(0);

    await act(async () => {
      await result.current.reloadCloud();
    });

    expect(result.current.cloudItems).toHaveLength(1);
    expect(result.current.cloudItems[0].id).toBe('r3');
  });

  test('when a device filter id is provided, then it is passed to the database query', async () => {
    const { result } = renderHook(() => useCloudAssets('device-2'));

    await act(flushAsync);

    expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledWith('device-2');
    expect(result.current.cloudItems).toEqual([]);
  });

  test('when no device filter id is provided, then all devices are queried', async () => {
    renderHook(() => useCloudAssets());

    await act(flushAsync);

    expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledWith(undefined);
  });

  test('when the device filter id changes, then the previous filter cloud items are cleared before the new query resolves', async () => {
    mockPhotosLocalDB.getAllCloudAssets
      .mockResolvedValueOnce([
        {
          remoteFileId: 'device-1-photo',
          deviceId: 'device-1',
          folderDate: 1000,
          uploadedAt: 1000,
          isFavorite: false,
          fileName: 'photo.jpg',
          fileSize: null,
          fileId: null,
          thumbnailPath: null,
          thumbnailBucketId: null,
          thumbnailBucketFile: null,
          thumbnailType: null,
          discoveredAt: 1000,
        },
      ])
      .mockImplementationOnce(() => new Promise(() => undefined)); // never resolves for device-2

    const { result, rerender } = renderHook(({ deviceFilterId }) => useCloudAssets(deviceFilterId), {
      initialProps: { deviceFilterId: 'device-1' },
    });

    await act(flushAsync);
    expect(result.current.cloudItems.map((item) => item.id)).toEqual(['device-1-photo']);

    await act(async () => {
      rerender({ deviceFilterId: 'device-2' });
      await flushAsync();
    });

    expect(result.current.cloudItems).toEqual([]);
  });

  test('when synced remote ids overlap with cloud assets, then duplicates are excluded', async () => {
    mockPhotosLocalDB.getAllCloudAssets.mockResolvedValueOnce([
      {
        remoteFileId: 'r1',
        deviceId: 'device-1',
        folderDate: 1000,
        uploadedAt: 1000,
        isFavorite: false,
        fileName: 'photo.jpg',
        fileSize: null,
        fileId: null,
        thumbnailPath: null,
        thumbnailBucketId: null,
        thumbnailBucketFile: null,
        thumbnailType: null,
        discoveredAt: 1000,
      },
      {
        remoteFileId: 'r2',
        deviceId: 'device-1',
        folderDate: 2000,
        uploadedAt: 2000,
        isFavorite: false,
        fileName: 'photo2.jpg',
        fileSize: null,
        fileId: null,
        thumbnailPath: null,
        thumbnailBucketId: null,
        thumbnailBucketFile: null,
        thumbnailType: null,
        discoveredAt: 2000,
      },
    ]);
    mockPhotosLocalDB.getSyncedRemoteFileIds.mockResolvedValueOnce(new Set(['r1']));

    const { result } = renderHook(() => useCloudAssets());

    await act(flushAsync);

    expect(result.current.cloudItems).toHaveLength(1);
    expect(result.current.cloudItems[0].id).toBe('r2');
  });

  describe('reload cooldown', () => {
    const DEBOUNCE_MS = 500;
    const MIN_COOLDOWN_MS = 2000;
    const FAST_RELOAD_MS = 800;
    const SLOW_RELOAD_MS = 3000;
    const QUIET_PERIOD_MS = 10000;
    const REVISION_COUNT = 5;
    const REVISION_INTERVAL_MS = 1000;

    const mockReloadDuration = (durationMs: number) => {
      mockPhotosLocalDB.getAllCloudAssets.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve([]), durationMs)),
      );
    };

    const advanceTime = async (ms: number) => {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });
    };

    test('when revisions keep arriving while a reload is running, then the next reload waits at least the minimum cooldown', async () => {
      mockReloadDuration(FAST_RELOAD_MS);
      renderHook(() => useCloudAssets());

      await advanceTime(FAST_RELOAD_MS + MIN_COOLDOWN_MS - 1);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(1);

      await advanceTime(1);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(2);
    });

    test('when the last reload was slow, then the next reload waits twice its duration', async () => {
      mockReloadDuration(SLOW_RELOAD_MS);
      renderHook(() => useCloudAssets());

      await advanceTime(SLOW_RELOAD_MS + SLOW_RELOAD_MS * 2 - 1);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(1);

      await advanceTime(1);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(2);
    });

    test('when the screen is closed during the wait, then no reload runs afterwards', async () => {
      mockReloadDuration(FAST_RELOAD_MS);
      const { unmount } = renderHook(() => useCloudAssets());

      await advanceTime(FAST_RELOAD_MS + 1);
      unmount();
      await advanceTime(SLOW_RELOAD_MS * 2);

      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(1);
    });

    test('when the first reload after a quiet period is requested, then it only waits for the debounce', async () => {
      const { rerender } = renderHook(() => useCloudAssets());
      await advanceTime(QUIET_PERIOD_MS);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(2);

      mockUseAppSelector.mockImplementation((selector: (s: { photos: ReturnType<typeof makeStoreState> }) => unknown) =>
        selector({ photos: makeStoreState({ cloudFetchRevision: 1 }) }),
      );
      rerender({});
      await advanceTime(DEBOUNCE_MS - 1);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(2);

      await advanceTime(1);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(3);
    });

    test('when reloads are fast and revisions arrive one second apart, then reloads are spaced at least the minimum cooldown', async () => {
      const reloadTimestamps: number[] = [];
      mockPhotosLocalDB.getAllCloudAssets.mockImplementation(async () => {
        reloadTimestamps.push(Date.now());
        return [];
      });
      const { rerender } = renderHook(() => useCloudAssets());

      for (let revision = 1; revision <= REVISION_COUNT; revision++) {
        mockUseAppSelector.mockImplementation(
          (selector: (s: { photos: ReturnType<typeof makeStoreState> }) => unknown) =>
            selector({ photos: makeStoreState({ cloudFetchRevision: revision }) }),
        );
        rerender({});
        await advanceTime(REVISION_INTERVAL_MS);
      }
      await advanceTime(QUIET_PERIOD_MS);

      const gapsMs = reloadTimestamps.slice(1).map((timestamp, index) => timestamp - reloadTimestamps[index]);
      expect(gapsMs.length).toBeGreaterThan(0);
      expect(Math.min(...gapsMs)).toBeGreaterThanOrEqual(MIN_COOLDOWN_MS);
    });

    test('when a manual reload is requested right after another reload, then it runs immediately', async () => {
      const { result } = renderHook(() => useCloudAssets());
      await advanceTime(1);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(1);

      await act(async () => {
        await result.current.reloadCloud();
      });

      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(2);
    });

    test('when manual requests arrive during a read, then they finish together after the immediate follow up read', async () => {
      mockReloadDuration(FAST_RELOAD_MS);
      const { result } = renderHook(() => useCloudAssets());
      await advanceTime(1);

      const onComplete = jest.fn();
      const firstReload = result.current.reloadCloud().then(onComplete);
      const secondReload = result.current.reloadCloud().then(onComplete);
      // The initial automatic request fires during the active read as well.
      await advanceTime(DEBOUNCE_MS - 1);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(1);
      expect(onComplete).not.toHaveBeenCalled();

      await advanceTime(FAST_RELOAD_MS - DEBOUNCE_MS);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(2);
      expect(onComplete).not.toHaveBeenCalled();

      await advanceTime(FAST_RELOAD_MS);
      await Promise.all([firstReload, secondReload]);
      expect(onComplete).toHaveBeenCalledTimes(2);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(2);
    });

    test('when a manual request interrupts the cooldown, then it finishes after the read already queued', async () => {
      mockReloadDuration(FAST_RELOAD_MS);
      const { result } = renderHook(() => useCloudAssets());
      await advanceTime(FAST_RELOAD_MS + 1);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(1);

      const onComplete = jest.fn();
      const reload = result.current.reloadCloud().then(onComplete);
      await advanceTime(1);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(2);
      expect(onComplete).not.toHaveBeenCalled();

      await advanceTime(FAST_RELOAD_MS);
      await reload;
      expect(onComplete).toHaveBeenCalledTimes(1);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(2);
    });

    test('when the device filter changes during a read, then the next read uses the latest filter without waiting', async () => {
      mockReloadDuration(FAST_RELOAD_MS);
      const { rerender } = renderHook(({ deviceFilterId }) => useCloudAssets(deviceFilterId), {
        initialProps: { deviceFilterId: 'device-1' },
      });
      await advanceTime(DEBOUNCE_MS);
      rerender({ deviceFilterId: 'device-2' });
      rerender({ deviceFilterId: 'device-3' });
      expect(mockPhotosLocalDB.getAllCloudAssets.mock.calls).toEqual([['device-1']]);

      await advanceTime(FAST_RELOAD_MS - DEBOUNCE_MS);
      expect(mockPhotosLocalDB.getAllCloudAssets.mock.calls).toEqual([['device-1'], ['device-3']]);
    });

    test('when one query fails, then the next reload waits for the other query to finish', async () => {
      const { result } = renderHook(() => useCloudAssets());
      await advanceTime(QUIET_PERIOD_MS);

      const readError = new Error('Cloud read failed');
      mockPhotosLocalDB.getAllCloudAssets.mockRejectedValueOnce(readError);
      mockPhotosLocalDB.getSyncedRemoteFileIds.mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(() => resolve(new Set()), FAST_RELOAD_MS)),
      );
      const onError = jest.fn();
      const failedReload = result.current.reloadCloud().catch(onError);
      const nextReload = result.current.reloadCloud();

      await advanceTime(FAST_RELOAD_MS - 1);
      expect(onError).not.toHaveBeenCalled();
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(3);

      await advanceTime(1);
      await Promise.all([failedReload, nextReload]);
      expect(onError).toHaveBeenCalledWith(readError);
      expect(mockPhotosLocalDB.getAllCloudAssets).toHaveBeenCalledTimes(4);
    });
  });
});
