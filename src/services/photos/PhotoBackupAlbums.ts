import * as MediaLibrary from 'expo-media-library/legacy';
import { Platform } from 'react-native';
import { logger } from 'src/services/common';
import { PhotoAssetScanner } from './PhotoAssetScanner';
import { isPermissionActive, PhotoPermissionStatus } from './photoPermissionService';

export const REMAINING_ASSETS_ALBUM_ID = 'remaining-assets';

const SMART_ALBUM_TYPE: MediaLibrary.AlbumType = 'smartAlbum';

export interface BackupAlbum {
  id: string;
  /** `null` for the entry that groups the assets outside every album, not counting Recents. */
  title: string | null;
  assetCount: number;
}

interface IosAlbum extends MediaLibrary.Album {
  /** `true` for the smart album that holds every asset (Recents). */
  isWholeLibrary: boolean;
}

/** iOS only gives access to the albums when the app can read the whole library. */
export const canListAlbums = (permissionStatus: PhotoPermissionStatus): boolean =>
  Platform.OS === 'ios' ? permissionStatus === 'granted' : isPermissionActive(permissionStatus);

/** Lists every iOS album, smart ones first. */
const listIosAlbums = async (libraryAssetCount: number): Promise<IosAlbum[]> => {
  const smartAlbums: IosAlbum[] = [];
  const userAlbums: IosAlbum[] = [];
  for (const album of await MediaLibrary.getAlbumsAsync({ includeSmartAlbums: true })) {
    const assetCount = await PhotoAssetScanner.countAssets(album.id);
    const isSmartAlbum = album.type === SMART_ALBUM_TYPE;
    const isWholeLibrary = isSmartAlbum && assetCount >= libraryAssetCount;
    (isSmartAlbum ? smartAlbums : userAlbums).push({ ...album, assetCount, isWholeLibrary });
  }
  return [...smartAlbums, ...userAlbums];
};

const listIosBackupAlbums = async (): Promise<BackupAlbum[]> => {
  const libraryAssetCount = await PhotoAssetScanner.countAssets();
  const iosAlbums = await listIosAlbums(libraryAssetCount);
  const assetIdsInAnyAlbum = new Set<string>();
  for (const album of iosAlbums) {
    if (album.isWholeLibrary || album.assetCount === 0) {
      continue;
    }
    for (const assetId of await PhotoAssetScanner.getAssetIdsInAlbum(album.id)) {
      assetIdsInAnyAlbum.add(assetId);
    }
  }
  const remainingAssets: BackupAlbum = {
    id: REMAINING_ASSETS_ALBUM_ID,
    title: null,
    assetCount: Math.max(0, libraryAssetCount - assetIdsInAnyAlbum.size),
  };
  return [...iosAlbums.map(({ id, title, assetCount }) => ({ id, title, assetCount })), remainingAssets];
};

const listAndroidBackupAlbums = async (): Promise<BackupAlbum[]> => {
  const backupAlbums: BackupAlbum[] = [];
  const androidAlbums = await MediaLibrary.getAlbumsAsync();
  androidAlbums.sort((first, second) => first.title.localeCompare(second.title));
  for (const { id, title } of androidAlbums) {
    backupAlbums.push({ id, title, assetCount: await PhotoAssetScanner.countAssets(id) });
  }
  const assetCountInAlbums = backupAlbums.reduce((total, album) => total + album.assetCount, 0);
  const remainingAssetCount = (await PhotoAssetScanner.countAssets()) - assetCountInAlbums;
  if (remainingAssetCount > 0) {
    backupAlbums.push({ id: REMAINING_ASSETS_ALBUM_ID, title: null, assetCount: remainingAssetCount });
  }
  return backupAlbums;
};

const filterAndroidAssets = async (
  assets: MediaLibrary.Asset[],
  selectedAlbumIds: Set<string>,
): Promise<MediaLibrary.Asset[]> => {
  if (!selectedAlbumIds.has(REMAINING_ASSETS_ALBUM_ID)) {
    return assets.filter((asset) => !!asset.albumId && selectedAlbumIds.has(asset.albumId));
  }
  const listedAlbumIds = new Set((await MediaLibrary.getAlbumsAsync()).map((album) => album.id));
  return assets.filter(
    (asset) => !asset.albumId || selectedAlbumIds.has(asset.albumId) || !listedAlbumIds.has(asset.albumId),
  );
};

const filterIosAssets = async (
  assets: MediaLibrary.Asset[],
  selectedAlbumIds: Set<string>,
): Promise<MediaLibrary.Asset[]> => {
  const includesRemainingAssets = selectedAlbumIds.has(REMAINING_ASSETS_ALBUM_ID);
  const assetIdsInSelectedAlbums = new Set<string>();
  const assetIdsInAnyAlbum = new Set<string>();

  // Only albums that still exist are queried: iOS returns the whole library for an unknown album id.
  for (const album of await listIosAlbums(assets.length)) {
    const isAlbumSelected = selectedAlbumIds.has(album.id);
    if (isAlbumSelected && album.isWholeLibrary) {
      return assets;
    }
    const isNeededForRemainingAssets = includesRemainingAssets && !album.isWholeLibrary;
    if (album.assetCount === 0 || (!isAlbumSelected && !isNeededForRemainingAssets)) {
      continue;
    }
    for (const assetId of await PhotoAssetScanner.getAssetIdsInAlbum(album.id)) {
      assetIdsInAnyAlbum.add(assetId);
      if (isAlbumSelected) {
        assetIdsInSelectedAlbums.add(assetId);
      }
    }
  }

  return assets.filter(
    (asset) => assetIdsInSelectedAlbums.has(asset.id) || (includesRemainingAssets && !assetIdsInAnyAlbum.has(asset.id)),
  );
};

export const photoBackupAlbums = {
  /** Lists the albums the user can include in the backup, each with its photo and video count. */
  async getAlbums(): Promise<BackupAlbum[]> {
    const startedAt = Date.now();
    const backupAlbums = Platform.OS === 'ios' ? await listIosBackupAlbums() : await listAndroidBackupAlbums();
    logger.info(`[PhotoBackupAlbums] Listed ${backupAlbums.length} albums in ${Date.now() - startedAt}ms`);
    return backupAlbums;
  },

  /**
   * Keeps the assets that belong to at least one selected album.
   *
   * @param selectedAlbumIds - `null` keeps every asset.
   */
  async filterAssetsInSelectedAlbums(
    assets: MediaLibrary.Asset[],
    selectedAlbumIds: string[] | null,
  ): Promise<MediaLibrary.Asset[]> {
    if (selectedAlbumIds === null) {
      return assets;
    }
    const startedAt = Date.now();
    const selectedAlbumIdSet = new Set(selectedAlbumIds);
    const selectedAssets =
      Platform.OS === 'ios'
        ? await filterIosAssets(assets, selectedAlbumIdSet)
        : await filterAndroidAssets(assets, selectedAlbumIdSet);

    logger.info(
      `[PhotoBackupAlbums] Kept ${selectedAssets.length}/${assets.length} assets from ${selectedAlbumIds.length} selected albums in ${Date.now() - startedAt}ms`,
    );
    return selectedAssets;
  },
};
