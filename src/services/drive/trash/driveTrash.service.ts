import { SdkManager } from '@internxt-mobile/services/common';
import { WithoutDeprecatedItemFields } from '@internxt-mobile/types/drive/deprecatedFields';
import { FetchTrashContentResponse } from '@internxt-mobile/types/drive/folder';
import type { TrashedFolder } from '@internxt/sdk/dist/drive/storage/types';
import { mapTrashFile, mapTrashFolder } from '../../../helpers/driveItemMappers';
import { driveFileService } from '../file';
import { driveFolderService } from '../folder';

export type TrashFileItem = FetchTrashContentResponse['result'][number];

export type TrashFolderItem = WithoutDeprecatedItemFields<TrashedFolder>;

export type TrashItem = TrashFileItem | TrashFolderItem;

export type FetchDriveTrashItemsResponse = {
  hasMore: boolean;
  items: TrashItem[];
};
// Limit the amount of trash items to fetch
const TRASH_ITEMS_LIMIT = 50;
class DriveTrashService {
  private sdk: SdkManager;
  constructor(sdk: SdkManager) {
    this.sdk = sdk;
  }

  public async getTrashFiles({ page }: { page: number }): Promise<FetchDriveTrashItemsResponse> {
    const { result } = await this.sdk.trash.getTrashedFilesPaginated(
      TRASH_ITEMS_LIMIT,
      TRASH_ITEMS_LIMIT * (page - 1),
      'files',
      true,
    );

    return {
      items: result.map(mapTrashFile),
      hasMore: TRASH_ITEMS_LIMIT === result.length,
    };
  }

  public async getTrashFolders({ page }: { page: number }): Promise<FetchDriveTrashItemsResponse> {
    const { result } = await this.sdk.trash.getTrashedFilesPaginated(
      TRASH_ITEMS_LIMIT,
      TRASH_ITEMS_LIMIT * (page - 1),
      'folders',
      true,
    );

    return {
      items: result.map(mapTrashFolder),
      hasMore: TRASH_ITEMS_LIMIT === result.length,
    };
  }

  public async deleteItemsPermanently(items: { uuid: string; type: 'folder' | 'file' }[]) {
    const itemsToDelete = items.map((item) => {
      return {
        uuid: item.uuid,
        type: item.type,
      };
    });
    return this.sdk.trash.deleteItemsPermanentlyByUUID({ items: itemsToDelete });
  }

  public async restoreFolder({
    destinationFolderUuid,
    folderUuid,
  }: {
    folderUuid: string;
    destinationFolderUuid: string;
  }) {
    return driveFolderService.moveFolder({
      folderUuid,
      destinationFolderUuid,
    });
  }

  public async restoreFile({ destinationFolderUuid, fileUuid }: { fileUuid: string; destinationFolderUuid: string }) {
    return driveFileService.moveFile({
      fileUuid,
      destinationFolderUuid,
    });
  }

  public async clearTrash() {
    return this.sdk.trash.clearTrash();
  }

  public async moveToTrash(items: { type: 'folder' | 'file'; uuid: string }[]) {
    const itemsToMove = items.map((item) => {
      return {
        uuid: item.uuid,
        type: item.type,
      };
    });
    return this.sdk.trash.addItemsToTrash({ items: itemsToMove });
  }
}

export const driveTrashService = new DriveTrashService(SdkManager.getInstance());
