import * as MediaLibrary from 'expo-media-library/legacy';
import { PhotoAssetScanner } from './PhotoAssetScanner';

jest.mock('expo-media-library/legacy', () => ({
  getAssetsAsync: jest.fn(),
  MediaType: { photo: 'photo', video: 'video' },
  SortBy: { modificationTime: 'modificationTime' },
}));

const mockGetAssets = MediaLibrary.getAssetsAsync as jest.MockedFunction<typeof MediaLibrary.getAssetsAsync>;

const makePage = (assetIds: string[], overrides: Partial<MediaLibrary.PagedInfo<MediaLibrary.Asset>> = {}) =>
  ({
    assets: assetIds.map((id) => ({ id, creationTime: 1000, modificationTime: 1000 })),
    hasNextPage: false,
    endCursor: '',
    totalCount: assetIds.length,
    ...overrides,
  }) as MediaLibrary.PagedInfo<MediaLibrary.Asset>;

describe('Photo asset scanner', () => {
  beforeEach(() => {
    mockGetAssets.mockReset();
  });

  test('when an album has more than one page, then the photos and videos of every page are returned', async () => {
    mockGetAssets
      .mockResolvedValueOnce(makePage(['asset-1', 'asset-2'], { hasNextPage: true, endCursor: 'cursor-1' }))
      .mockResolvedValueOnce(makePage(['asset-3']));

    const assetIds = await PhotoAssetScanner.getAssetIdsInAlbum('album-1');

    expect(assetIds).toEqual(['asset-1', 'asset-2', 'asset-3']);
    expect(mockGetAssets).toHaveBeenCalledTimes(2);
    expect(mockGetAssets).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ album: 'album-1', mediaType: ['photo', 'video'], after: undefined }),
    );
    expect(mockGetAssets).toHaveBeenNthCalledWith(2, expect.objectContaining({ album: 'album-1', after: 'cursor-1' }));
  });

  test('when an album is empty, then no photos are returned', async () => {
    mockGetAssets.mockResolvedValueOnce(makePage([]));

    expect(await PhotoAssetScanner.getAssetIdsInAlbum('album-1')).toEqual([]);
  });

  test('when the photos of an album are counted, then the total of the album is returned and not the size of the page', async () => {
    mockGetAssets.mockResolvedValueOnce(makePage(['asset-1'], { hasNextPage: true, totalCount: 250 }));

    expect(await PhotoAssetScanner.countAssets('album-1')).toBe(250);
    expect(mockGetAssets).toHaveBeenCalledWith(
      expect.objectContaining({ album: 'album-1', mediaType: ['photo', 'video'] }),
    );
  });

  test('when no album is given, then the whole library is counted', async () => {
    mockGetAssets.mockResolvedValueOnce(makePage(['asset-1'], { totalCount: 3400 }));

    expect(await PhotoAssetScanner.countAssets()).toBe(3400);
    expect(mockGetAssets).toHaveBeenCalledWith(expect.objectContaining({ album: undefined }));
  });
});
