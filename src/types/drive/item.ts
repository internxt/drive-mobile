import { Thumbnail } from '@internxt/sdk/dist/drive/storage/types';
import { DownloadedThumbnail } from './file';

/**
 * Item properties needed for UI components
 * Simplified from DriveItem with all fields optional except the base ones
 */
export interface DriveItemData {
  name: string;
  uuid: string;
  plainName?: string | null;
  updatedAt: string;
  createdAt: string;
  isFolder: boolean;
  // File-specific fields (only present when isFolder = false)
  folderUuid?: string | null;
  fileId?: string | null;
  type?: string;
  size?: number | string;
  bucket?: string | null;
  // Folder-specific fields (only present when isFolder = true)
  parentUuid?: string;
  // Shared/Link fields
  code?: string;
  token?: string;
  shareId?: string;
  // UI fields
  currentThumbnail?: Thumbnail | null;
  thumbnails?: Thumbnail[];
  thumbnail?: DownloadedThumbnail;
}

/**
 * Focused/selected item in the UI
 * Represents the item currently being acted upon
 */
export type FocusedItem = {
  name: string;
  parentUuid?: string;
  folderUuid?: string;
  fileId?: string | null;
  type?: string;
  size?: string | number;
  updatedAt: string;
  code?: string;
  token?: string;
  shareId?: string;
  isFromFolderActions?: boolean;
  isFolder: boolean;
  bucket?: string;
  uuid: string;
  thumbnails?: Thumbnail[];
} | null;

/**
 * Item status for UI operations
 */
export enum DriveItemStatus {
  Idle = 'idle',
  Uploading = 'uploading',
  Downloading = 'downloading',
}

/**
 * List item with status and progress
 * Used in DriveList component
 */
export interface DriveListItem {
  id: string;
  status: DriveItemStatus;
  progress?: number;
  /** Files found so far while a folder upload is still being scanned */
  scannedFileCount?: number;
  /** Present only for the folder-upload progress item */
  folderUploadProgress?: {
    uploadedFiles: number;
    totalFiles: number;
    failedFiles: number;
  };
  data: DriveItemData;
}

/**
 * SQLite row representation of a drive item
 */
export interface SqliteDriveItemRow {
  bucket: string | null;
  color: string | null;
  encrypt_version: string | null;
  icon: string | null;
  icon_id: number | null;
  is_folder: boolean;
  name: string;
  user_id: number;
  file_id: string | null;
  size: number | null;
  type: string | null;
  created_at: string;
  updated_at: string;
  thumbnails: Array<Thumbnail>;
  plain_name: string;
  uuid: string;
  parent_uuid?: string;
  folder_uuid?: string;
}

/**
 * Data needed to insert a drive item into SQLite
 */
export type InsertSqliteDriveItemRowData = Pick<
  SqliteDriveItemRow,
  | 'bucket'
  | 'color'
  | 'encrypt_version'
  | 'icon'
  | 'icon_id'
  | 'is_folder'
  | 'name'
  | 'user_id'
  | 'file_id'
  | 'size'
  | 'type'
  | 'created_at'
  | 'updated_at'
  | 'uuid'
  | 'folder_uuid'
  | 'parent_uuid'
> & { plain_name: string | null };
