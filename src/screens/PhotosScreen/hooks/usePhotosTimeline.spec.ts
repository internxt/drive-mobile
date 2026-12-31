import { renderHook } from '@testing-library/react-native';
import strings from 'assets/lang/strings';
import { useAppSelector } from 'src/store/hooks';
import { CloudPhotoItem } from '../types';
import { useCloudAssets } from './useCloudAssets';
import { useLocalAssets } from './useLocalAssets';
import { usePhotosTimeline } from './usePhotosTimeline';

jest.mock('./useLocalAssets', () => ({
  useLocalAssets: jest.fn(),
}));

jest.mock('./useCloudAssets', () => ({
  useCloudAssets: jest.fn(),
}));

jest.mock('src/store/hooks', () => ({
  useAppSelector: jest.fn(),
}));

const mockUseLocalAssets = useLocalAssets as jest.Mock;
const mockUseCloudAssets = useCloudAssets as jest.Mock;
const mockUseAppSelector = useAppSelector as jest.Mock;

const photosState = {
  deviceId: 'current-device',
  syncStatus: 'idle',
  sessionTotalAssets: 0,
  sessionUploadedAssets: 0,
  sessionBlockedAssets: 0,
  isFetchingCloudHistory: false,
  isPaused: false,
  pendingBackupAssets: 0,
  disabledReason: null,
  assetUploadErroredCount: 0,
};

const appState = { language: 'en' };

// Only the fields read by assetToPhotoItem/groupAssetsByDate are needed here.
const localAsset = {
  id: 'local-1',
  uri: 'file://local-1.jpg',
  creationTime: 1_000_000,
  mediaType: 'photo',
  duration: 0,
} as never;

const cloudItem: CloudPhotoItem = {
  id: 'cloud-1',
  type: 'cloud-only',
  mediaType: 'photo',
  thumbnailPath: null,
  thumbnailBucketId: null,
  thumbnailBucketFile: null,
  thumbnailType: null,
  deviceId: 'other-device',
  folderDate: 1_000_000,
  uploadedAt: 1_000_000,
  isFavorite: false,
  fileName: 'cloud-1.jpg',
  isLivePhoto: false,
};

beforeEach(() => {
  jest.clearAllMocks();
  mockUseAppSelector.mockImplementation(
    (selector: (s: { photos: typeof photosState; app: typeof appState }) => unknown) =>
      selector({ photos: photosState, app: appState }),
  );
  mockUseLocalAssets.mockReturnValue({
    assets: [localAsset],
    isLoading: false,
    hasLoadedLocalAssetsOnce: true,
    syncedIds: new Set(),
    burstRepresentativeIdSet: new Set(),
    incompleteUploadBurstIdSet: new Set(),
    localDeletionDetectedCount: 0,
    loadNextPage: jest.fn(),
    reload: jest.fn(),
  });
  mockUseCloudAssets.mockReturnValue({
    cloudItems: [cloudItem],
    reloadCloud: jest.fn(),
  });
});

describe('usePhotosTimeline', () => {
  test('when the filter is "All devices", then both local and cloud items are shown', () => {
    const { result } = renderHook(() => usePhotosTimeline(null));

    const allIds = result.current.timelineDateGroups.flatMap((entry) => entry.group.photos.map((photo) => photo.id));
    expect(allIds).toEqual(expect.arrayContaining(['local-1', 'cloud-1']));
  });

  test('when the filter matches the current device, then both local and cloud items are shown', () => {
    const { result } = renderHook(() => usePhotosTimeline('current-device'));

    const allIds = result.current.timelineDateGroups.flatMap((entry) => entry.group.photos.map((photo) => photo.id));
    expect(allIds).toEqual(expect.arrayContaining(['local-1', 'cloud-1']));
  });

  test('when the filter is a different device, then local items are hidden and only that device cloud items show', () => {
    const { result } = renderHook(() => usePhotosTimeline('other-device'));

    const allIds = result.current.timelineDateGroups.flatMap((entry) => entry.group.photos.map((photo) => photo.id));
    expect(allIds).toEqual(['cloud-1']);
    expect(allIds).not.toContain('local-1');
  });

  test('when local assets have not finished their first load yet, then cloud items are withheld to avoid a reorder-after-mount scroll jump', () => {
    mockUseLocalAssets.mockReturnValue({
      assets: [],
      isLoading: true,
      hasLoadedLocalAssetsOnce: false,
      syncedIds: new Set(),
      burstRepresentativeIdSet: new Set(),
      incompleteUploadBurstIdSet: new Set(),
      localDeletionDetectedCount: 0,
      loadNextPage: jest.fn(),
      reload: jest.fn(),
    });

    const { result } = renderHook(() => usePhotosTimeline(null));

    expect(result.current.timelineDateGroups).toEqual([]);
  });

  test('when local assets have not finished loading but the filter targets another device, then that device cloud items still show', () => {
    mockUseLocalAssets.mockReturnValue({
      assets: [],
      isLoading: true,
      hasLoadedLocalAssetsOnce: false,
      syncedIds: new Set(),
      burstRepresentativeIdSet: new Set(),
      incompleteUploadBurstIdSet: new Set(),
      localDeletionDetectedCount: 0,
      loadNextPage: jest.fn(),
      reload: jest.fn(),
    });

    const { result } = renderHook(() => usePhotosTimeline('other-device'));

    const allIds = result.current.timelineDateGroups.flatMap((entry) => entry.group.photos.map((photo) => photo.id));
    expect(allIds).toEqual(['cloud-1']);
  });
  test('when more local pages are still loading, then all cloud photos already appear in the timeline', () => {
    const olderCloudItem: CloudPhotoItem = {
      ...cloudItem,
      id: 'cloud-older',
      folderDate: 1_000_000 - 2 * 24 * 60 * 60 * 1000,
    };
    const newerCloudItem: CloudPhotoItem = {
      ...cloudItem,
      id: 'cloud-newer',
      folderDate: 1_000_000 + 2 * 24 * 60 * 60 * 1000,
    };
    mockUseLocalAssets.mockReturnValue({
      ...mockUseLocalAssets(),
      isLoading: true,
    });
    mockUseCloudAssets.mockReturnValue({
      cloudItems: [newerCloudItem, cloudItem, olderCloudItem],
      reloadCloud: jest.fn(),
    });

    const { result } = renderHook(() => usePhotosTimeline(null));

    const allIds = result.current.timelineDateGroups.flatMap((entry) => entry.group.photos.map((photo) => photo.id));
    expect(allIds).toEqual(expect.arrayContaining(['local-1', 'cloud-newer', 'cloud-1', 'cloud-older']));
  });

  test('when every local page has loaded, then older cloud photos are shown too', () => {
    const olderCloudItem: CloudPhotoItem = {
      ...cloudItem,
      id: 'cloud-older',
      folderDate: 1_000_000 - 2 * 24 * 60 * 60 * 1000,
    };
    mockUseCloudAssets.mockReturnValue({ cloudItems: [cloudItem, olderCloudItem], reloadCloud: jest.fn() });

    const { result } = renderHook(() => usePhotosTimeline(null));

    const allIds = result.current.timelineDateGroups.flatMap((entry) => entry.group.photos.map((photo) => photo.id));
    expect(allIds).toContain('cloud-older');
  });

  test('when only the number of uploaded photos changes, then the timeline groups keep the same reference', () => {
    const { result, rerender } = renderHook(() => usePhotosTimeline(null));
    const previousGroups = result.current.timelineDateGroups;
    const previousInputs = result.current.syncStatusInputs;

    const uploadingState = { ...photosState, syncStatus: 'uploading', sessionTotalAssets: 5, sessionUploadedAssets: 2 };
    mockUseAppSelector.mockImplementation(
      (selector: (s: { photos: typeof photosState; app: typeof appState }) => unknown) =>
        selector({ photos: uploadingState, app: appState }),
    );
    rerender({});

    expect(result.current.timelineDateGroups).toBe(previousGroups);
    expect(result.current.syncStatusInputs).not.toBe(previousInputs);
    expect(result.current.syncStatusInputs).toMatchObject({ remainingCount: 3, backupProgress: 0.4 });
  });

  test('when some photos of a backup are put on hold, then they count as processed and not as left to upload', () => {
    const backupState = {
      ...photosState,
      syncStatus: 'uploading',
      sessionTotalAssets: 10,
      sessionUploadedAssets: 2,
      sessionBlockedAssets: 5,
    };
    mockUseAppSelector.mockImplementation(
      (selector: (s: { photos: typeof photosState; app: typeof appState }) => unknown) =>
        selector({ photos: backupState, app: appState }),
    );

    const { result } = renderHook(() => usePhotosTimeline(null));

    expect(result.current.syncStatusInputs).toMatchObject({ remainingCount: 3, backupProgress: 0.7 });
  });

  test('when the app language changes, then the day headers are shown in the new language', () => {
    const todayAsset = { ...(localAsset as object), creationTime: Date.now() } as never;
    mockUseLocalAssets.mockReturnValue({ ...mockUseLocalAssets(), assets: [todayAsset] });
    let language = 'en';
    mockUseAppSelector.mockImplementation((selector: (s: unknown) => unknown) =>
      selector({ photos: photosState, app: { language } }),
    );
    strings.setLanguage('en');
    const { result, rerender } = renderHook(() => usePhotosTimeline(null));
    const getTodayLabel = () =>
      result.current.timelineDateGroups.find((entry) => entry.group.photos.some((photo) => photo.id === 'local-1'))
        ?.group.label;
    const englishLabel = getTodayLabel();

    language = 'es';
    strings.setLanguage('es');
    rerender({});
    const spanishLabel = getTodayLabel();
    strings.setLanguage('en');

    expect(englishLabel).toBe('Today');
    expect(spanishLabel).toBe('Hoy');
  });

  test('when nothing changes between two renders, then the timeline groups keep the same reference', () => {
    const { result, rerender } = renderHook(() => usePhotosTimeline(null));
    const previousGroups = result.current.timelineDateGroups;

    mockUseLocalAssets.mockReturnValue({ ...mockUseLocalAssets(), syncedIds: new Set() });
    mockUseCloudAssets.mockReturnValue({ cloudItems: [cloudItem], reloadCloud: jest.fn() });
    rerender({});

    expect(result.current.timelineDateGroups).toBe(previousGroups);
  });
});
