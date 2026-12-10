import { act, renderHook } from '@testing-library/react-native';
import { photosLocalDB } from 'src/services/photos/database/photosLocalDB';
import { useAppSelector } from 'src/store/hooks';
import { useLocalAssetsSyncStatus } from './useLocalAssetsSyncStatus';

jest.useFakeTimers();

const UPLOADED_ASSETS_REFRESH_INTERVAL_MS = 2000;

jest.mock('src/services/photos/database/photosLocalDB', () => ({
  photosLocalDB: {
    init: jest.fn().mockResolvedValue(undefined),
    getSyncedEntries: jest.fn(),
    getIncompleteBurstAssets: jest.fn(),
  },
}));

jest.mock('src/store/hooks', () => ({
  useAppSelector: jest.fn(),
}));

const mockPhotosLocalDB = photosLocalDB as jest.Mocked<typeof photosLocalDB>;
const mockUseAppSelector = useAppSelector as jest.Mock;

const storeState = {
  syncStatus: 'idle',
  sessionUploadedAssets: 0,
  isFetchingCloudHistory: false,
  cloudFetchRevision: 0,
};

const flushAsync = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.clearAllTimers();
  storeState.sessionUploadedAssets = 0;
  mockPhotosLocalDB.getSyncedEntries.mockResolvedValue(new Map());
  mockPhotosLocalDB.getIncompleteBurstAssets.mockResolvedValue([]);
  mockUseAppSelector.mockImplementation((selector: (s: { photos: typeof storeState }) => unknown) =>
    selector({ photos: storeState }),
  );
});

describe('local assets sync status', () => {
  test('when the list of loaded photos changes, then the status is read again right away', async () => {
    const { rerender } = renderHook(({ ids }: { ids: string[] }) => useLocalAssetsSyncStatus(ids), {
      initialProps: { ids: ['a1'] },
    });
    await act(flushAsync);
    expect(mockPhotosLocalDB.getSyncedEntries).toHaveBeenCalledTimes(1);

    rerender({ ids: ['a1', 'a2'] });
    await act(flushAsync);

    expect(mockPhotosLocalDB.getSyncedEntries).toHaveBeenCalledTimes(2);
    expect(mockPhotosLocalDB.getSyncedEntries).toHaveBeenLastCalledWith(['a1', 'a2']);
  });

  test('when several photos finish uploading in quick succession, then the database is read once after the interval', async () => {
    const ids = ['a1'];
    const { rerender } = renderHook(() => useLocalAssetsSyncStatus(ids));
    await act(flushAsync);
    mockPhotosLocalDB.getSyncedEntries.mockClear();
    act(() => {
      jest.advanceTimersByTime(UPLOADED_ASSETS_REFRESH_INTERVAL_MS);
    });
    await act(flushAsync);
    mockPhotosLocalDB.getSyncedEntries.mockClear();

    for (const uploadedCount of [1, 2, 3]) {
      storeState.sessionUploadedAssets = uploadedCount;
      rerender({});
    }
    await act(flushAsync);
    expect(mockPhotosLocalDB.getSyncedEntries).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(UPLOADED_ASSETS_REFRESH_INTERVAL_MS);
    });
    await act(flushAsync);

    expect(mockPhotosLocalDB.getSyncedEntries).toHaveBeenCalledTimes(1);
  });
});
