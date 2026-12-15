import { SharedFiles, SharedFolders } from '@internxt-mobile/types/drive/shared';
import type { Thumbnail } from '@internxt-mobile/types/drive/file';
import type { components } from '@internxt/sdk/dist/schema';
import { TrashFileItem, TrashFolderItem } from '../services/drive/trash';

type ThumbnailDto = components['schemas']['ThumbnailDto'];

/**
 * Adds isFolder field to a file item
 */
export const mapFileWithIsFolder = <T extends object>(file: T): T & { isFolder: false } => ({
  ...file,
  isFolder: false,
});

/**
 * Adds isFolder field to a folder item
 */
export const mapFolderWithIsFolder = <T extends object>(folder: T): T & { isFolder: true } => ({
  ...folder,
  isFolder: true,
});

/**
 * Maps trash files
 */
export const mapTrashFile = (file: TrashFileItem) => ({
  ...file,
  isFolder: false,
});

/**
 * Maps trash folders
 */
export const mapTrashFolder = (folder: TrashFolderItem) => ({
  ...folder,
  isFolder: true,
});

/**
 * Maps shared files
 */
export const mapSharedFile = (file: SharedFiles) => ({
  ...file,
  isFolder: false,
});

/**
 * Maps shared folders
 */
export const mapSharedFolder = (folder: SharedFolders) => ({
  ...folder,
  isFolder: true,
});

/**
 * Maps an API thumbnail to the local thumbnail shape
 */
export const mapThumbnail = (thumbnail: ThumbnailDto): Thumbnail => ({
  id: thumbnail.id,
  max_width: thumbnail.maxWidth,
  max_height: thumbnail.maxHeight,
  type: thumbnail.type,
  size: thumbnail.size,
  bucket_id: thumbnail.bucketId,
  bucket_file: thumbnail.bucketFile,
  encrypt_version: thumbnail.encryptVersion,
});
