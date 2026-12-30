import * as MediaLibrary from 'expo-media-library/legacy';
import { Platform } from 'react-native';
import { PhotoAssetScanner } from './PhotoAssetScanner';
import { photoBackupAlbums, REMAINING_ASSETS_ALBUM_ID } from './PhotoBackupAlbums';

jest.mock('expo-media-library/legacy', () => ({ getAlbumsAsync: jest.fn() }));
jest.mock('./PhotoAssetScanner', () => ({
  PhotoAssetScanner: { getAssetIdsInAlbum: jest.fn(), countAssets: jest.fn() },
}));

const mockGetAlbums = MediaLibrary.getAlbumsAsync as jest.Mock;
const mockScanner = PhotoAssetScanner as jest.Mocked<typeof PhotoAssetScanner>;

const LIBRARY_ASSET_IDS = ['photo', 'trip-photo', 'screenshot', 'favorite-screenshot'];
const ASSET_IDS_BY_ALBUM: Record<string, string[]> = {
  recents: LIBRARY_ASSET_IDS,
  screenshots: ['screenshot', 'favorite-screenshot'],
  favorites: ['favorite-screenshot'],
  selfies: [],
  trips: ['trip-photo'],
};
const IOS_ALBUMS = [
  { id: 'trips', title: 'Trips', type: 'album' },
  { id: 'recents', title: 'Recents', type: 'smartAlbum' },
  { id: 'screenshots', title: 'Screenshots', type: 'smartAlbum' },
  { id: 'favorites', title: 'Favorites', type: 'smartAlbum' },
  { id: 'selfies', title: 'Selfies', type: 'smartAlbum' },
];

const buildAssets = (assets: { id: string; albumId?: string }[]) => assets as MediaLibrary.Asset[];
const iosAssets = buildAssets(LIBRARY_ASSET_IDS.map((id) => ({ id })));

const filterAssetIds = async (assets: MediaLibrary.Asset[], selectedAlbumIds: string[] | null) =>
  (await photoBackupAlbums.filterAssetsInSelectedAlbums(assets, selectedAlbumIds)).map((asset) => asset.id);

describe('Folders included in the backup', () => {
  const originalPlatform = Platform.OS;

  beforeEach(() => {
    jest.clearAllMocks();
    Platform.OS = 'ios';
    mockGetAlbums.mockResolvedValue(IOS_ALBUMS);
    mockScanner.getAssetIdsInAlbum.mockImplementation(async (albumId) => ASSET_IDS_BY_ALBUM[albumId]);
    mockScanner.countAssets.mockImplementation(async (albumId) =>
      albumId ? ASSET_IDS_BY_ALBUM[albumId].length : LIBRARY_ASSET_IDS.length,
    );
  });

  afterEach(() => {
    Platform.OS = originalPlatform;
  });

  test('when all folders are included, then every photo is kept without reading the folders', async () => {
    expect(await filterAssetIds(iosAssets, null)).toEqual(LIBRARY_ASSET_IDS);
    expect(mockGetAlbums).not.toHaveBeenCalled();
  });

  test('when albums are listed on iOS, then all of them are shown and the rest of the photos go last', async () => {
    expect(await photoBackupAlbums.getAlbums()).toEqual([
      { id: 'recents', title: 'Recents', assetCount: 4 },
      { id: 'screenshots', title: 'Screenshots', assetCount: 2 },
      { id: 'favorites', title: 'Favorites', assetCount: 1 },
      { id: 'selfies', title: 'Selfies', assetCount: 0 },
      { id: 'trips', title: 'Trips', assetCount: 1 },
      { id: REMAINING_ASSETS_ALBUM_ID, title: null, assetCount: 1 },
    ]);
  });

  test('when everything but the screenshots is selected on iOS, then only the screenshots in another selected album are kept', async () => {
    expect(await filterAssetIds(iosAssets, ['favorites', 'trips', REMAINING_ASSETS_ALBUM_ID])).toEqual([
      'photo',
      'trip-photo',
      'favorite-screenshot',
    ]);
  });

  test('when a photo is in two selected albums on iOS, then it is kept only once', async () => {
    expect(await filterAssetIds(iosAssets, ['screenshots', 'favorites'])).toEqual([
      'screenshot',
      'favorite-screenshot',
    ]);
  });

  test('when only the rest of the photos is selected on iOS, then photos in any listed album are left out', async () => {
    expect(await filterAssetIds(iosAssets, [REMAINING_ASSETS_ALBUM_ID])).toEqual(['photo']);
  });

  test('when the album with the whole library is selected on iOS, then every photo is kept', async () => {
    expect(await filterAssetIds(iosAssets, ['recents'])).toEqual(LIBRARY_ASSET_IDS);
  });

  test('when only an empty album is selected on iOS, then no photo is kept', async () => {
    expect(await filterAssetIds(iosAssets, ['selfies'])).toEqual([]);
  });

  test('when the selected album no longer exists on iOS, then no photo is kept', async () => {
    expect(await filterAssetIds(iosAssets, ['removed-album'])).toEqual([]);
    expect(mockScanner.getAssetIdsInAlbum).not.toHaveBeenCalled();
  });

  test('when a folder is selected on Android, then only its photos are kept', async () => {
    Platform.OS = 'android';
    const assets = buildAssets([
      { id: 'asset-1', albumId: 'camera' },
      { id: 'asset-2', albumId: 'screenshots' },
    ]);

    expect(await filterAssetIds(assets, ['camera'])).toEqual(['asset-1']);
  });

  test('when the rest of the photos is selected on Android, then the photos outside every folder are kept too', async () => {
    Platform.OS = 'android';
    const assets = buildAssets([
      { id: 'loose-photo', albumId: 'unnamed-folder' },
      { id: 'trip-photo', albumId: 'trips' },
      { id: 'screenshot', albumId: 'screenshots' },
    ]);

    expect(await filterAssetIds(assets, [REMAINING_ASSETS_ALBUM_ID])).toEqual(['loose-photo']);
    expect(await filterAssetIds(assets, ['trips', REMAINING_ASSETS_ALBUM_ID])).toEqual(['loose-photo', 'trip-photo']);
  });

  test('when there are photos outside every folder on Android, then the rest of the photos go last', async () => {
    Platform.OS = 'android';
    mockGetAlbums.mockResolvedValue([{ id: 'screenshots', title: 'Screenshots' }]);

    expect(await photoBackupAlbums.getAlbums()).toEqual([
      { id: 'screenshots', title: 'Screenshots', assetCount: 2 },
      { id: REMAINING_ASSETS_ALBUM_ID, title: null, assetCount: 2 },
    ]);
  });

  test('when every photo is in a folder on Android, then the folders are sorted by name and the rest of the photos go last', async () => {
    Platform.OS = 'android';

    expect(await photoBackupAlbums.getAlbums()).toEqual([
      { id: 'favorites', title: 'Favorites', assetCount: 1 },
      { id: 'recents', title: 'Recents', assetCount: 4 },
      { id: 'screenshots', title: 'Screenshots', assetCount: 2 },
      { id: 'selfies', title: 'Selfies', assetCount: 0 },
      { id: 'trips', title: 'Trips', assetCount: 1 },
      { id: REMAINING_ASSETS_ALBUM_ID, title: null, assetCount: 0 },
    ]);
  });
});
