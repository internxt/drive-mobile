import { StorageAccessFramework } from 'expo-file-system/legacy';
import { useRef, useState } from 'react';
import { Platform } from 'react-native';
import uuid from 'react-native-uuid';

import { useDrive } from '@internxt-mobile/hooks/drive';
import { logger } from '@internxt-mobile/services/common';
import { stripFileUri } from '@internxt-mobile/services/common/uri/uriHelpers';
import { UPLOAD_FREE_SPACE_MULTIPLIER } from '@internxt-mobile/services/drive/file/utils/deviceStorageErrors';
import { EmptyFileNotAllowedError } from '@internxt-mobile/services/drive/file/utils/emptyFileErrors';
import {
  FileSizeExceededError,
  notifyFilesExcludedBySize,
} from '@internxt-mobile/services/drive/file/utils/fileSizeErrors';
import { filterOversizedFromTree } from '../../../../services/drive/folder/utils/filterOversizedFromTree';
import errorService from '@internxt-mobile/services/ErrorService';
import { DriveFileData } from '@internxt-mobile/types/drive/file';
import strings from '../../../../../assets/lang/strings';
import analytics, { DriveAnalyticsEvent } from '../../../../services/AnalyticsService';
import { driveFolderService } from '../../../../services/drive/folder/driveFolder.service';
import { FolderReadError } from '../../../../services/drive/folder/errors';
import {
  createFolderWithMerge,
  FOLDER_MULTIPART_UPLOAD_CONCURRENCY,
  FOLDER_UPLOAD_CONCURRENCY,
  getMaxDepth,
  uploadFolderContents,
} from '../../../../services/drive/folder/folderOrchestration.service';
import {
  folderTraversalService,
  throwIfScanCancelled,
} from '../../../../services/drive/folder/folderTraversal.service';
import { folderUploadService } from '../../../../services/drive/folder/folderUpload.service';
import { folderUploadCancellationService } from '../../../../services/drive/folder/folderUploadCancellation.service';
import { AbortError } from '../../../../network/errors';
import { MAX_SIZE_FOR_SINGLE_UPLOAD } from '../../../../network/uploadLimits';
import { buildFolderUploadTempFileName } from '../../../../services/drive/folder/utils/buildFolderUploadTempFileName';
import { getFolderUploadRequiredSpace } from '../../../../services/drive/folder/utils/getFolderUploadRequiredSpace';
import { getUniqueFolderName } from '../../../../services/drive/folder/utils/getUniqueFolderName';
import { driveTrashService } from '../../../../services/drive/trash/driveTrash.service';
import fileSystemService from '../../../../services/FileSystemService';
import notificationsService from '../../../../services/NotificationsService';
import { useAppDispatch, useAppSelector } from '../../../../store/hooks';
import { driveActions, driveThunks } from '../../../../store/slices/drive';
import { storageSelectors, storageThunks } from '../../../../store/slices/storage';
import { uiActions } from '../../../../store/slices/ui';
import { INFINITE_PLAN, NotificationType, ProgressCallback } from '../../../../types';
import { FolderTreeNode } from '../../../../types/drive/folderUpload';
import { NameCollisionAction } from '../../NameCollisionModal';

const MIN_PROGRESS_DISPATCH_INTERVAL = 300;
// On iOS only the encrypted copy is written: the original file is read in place.
const IOS_FOLDER_UPLOAD_FREE_SPACE_MULTIPLIER = 1.3;

// eslint-disable-next-line @typescript-eslint/no-empty-function
const noopProgress: ProgressCallback = () => {};

const uploadFolderFileIOS = async (
  fileNode: FolderTreeNode,
  parentUuid: string,
  signal: AbortSignal,
  uploadAndCreateFileEntry: UploadFileEntryFn,
  onEmptyFileSkipped: () => void,
  onOversizedFileSkipped: (fileName: string) => void,
): Promise<void> => {
  const filePath = stripFileUri(fileNode.uri);
  const { extension, plainName } = getFileExtensionAndPlainName(fileNode.name);
  try {
    await uploadAndCreateFileEntry(
      filePath,
      plainName,
      extension,
      parentUuid,
      noopProgress,
      undefined,
      undefined,
      signal,
    );
  } catch (err) {
    if (err instanceof EmptyFileNotAllowedError) onEmptyFileSkipped();
    else if (err instanceof FileSizeExceededError) onOversizedFileSkipped(fileNode.name);
    throw err;
  }
};

export const uploadFolderFileAndroid = async (
  fileNode: FolderTreeNode,
  parentUuid: string,
  signal: AbortSignal,
  uploadId: string,
  uploadAndCreateFileEntry: UploadFileEntryFn,
  onEmptyFileSkipped: () => void,
  onOversizedFileSkipped: (fileName: string) => void,
): Promise<void> => {
  const { extension, plainName } = getFileExtensionAndPlainName(fileNode.name);
  const tempPath = fileSystemService.tmpFilePath(buildFolderUploadTempFileName(uploadId, extension));
  const tempUri = fileSystemService.pathToUri(tempPath);
  try {
    await StorageAccessFramework.copyAsync({ from: fileNode.uri, to: tempUri });
    if (signal.aborted) {
      throw new AbortError();
    }
    await uploadAndCreateFileEntry(
      tempPath,
      plainName,
      extension,
      parentUuid,
      noopProgress,
      undefined,
      undefined,
      signal,
    );
  } catch (err) {
    if (err instanceof EmptyFileNotAllowedError) onEmptyFileSkipped();
    else if (err instanceof FileSizeExceededError) onOversizedFileSkipped(fileNode.name);
    throw err;
  } finally {
    await fileSystemService.unlinkIfExists(tempPath).catch((e) => {
      logger.warn('[useFolderUpload] Failed to unlink temp file: ' + (e as Error).message);
    });
  }
};

const showFolderUploadResult = (
  result: { cancelled: boolean; failedFiles: number; uploadedFiles: number; totalFiles: number; skippedFiles: number },
  folderName: string,
) => {
  if (result.cancelled) {
    notificationsService.show({ type: NotificationType.Info, text1: strings.messages.folderUploadCancelled });
  } else if (result.failedFiles === 0 && result.skippedFiles === 0) {
    notificationsService.show({
      type: NotificationType.Success,
      text1: strings.formatString(strings.messages.folderUploadCompleted, result.uploadedFiles, folderName) as string,
    });
  } else {
    notificationsService.show({
      type: NotificationType.Warning,
      text1: strings.formatString(
        strings.messages.folderUploadPartialWithSkipped,
        result.uploadedFiles,
        result.totalFiles,
        result.failedFiles,
        result.skippedFiles,
      ) as string,
    });
  }
};

const getFileExtensionAndPlainName = (name: string): { extension: string; plainName: string } => {
  const lastDot = name.lastIndexOf('.');
  if (lastDot <= 0) return { extension: '', plainName: name };
  return { extension: name.slice(lastDot + 1).toLowerCase(), plainName: name.slice(0, lastDot) };
};

type UploadFileEntryFn = (
  filePath: string,
  fileName: string,
  fileExtension: string,
  currentFolderId: string,
  progressCallback: ProgressCallback,
  modificationTime?: string,
  creationTime?: string,
  signal?: AbortSignal,
) => Promise<DriveFileData>;

export interface FolderUploadCollisionModalState {
  isOpen: boolean;
  folderName: string;
  onConfirm: (action: NameCollisionAction) => void;
  onClose: () => void;
}

export const useFolderUpload = ({ uploadAndCreateFileEntry }: { uploadAndCreateFileEntry: UploadFileEntryFn }) => {
  const dispatch = useAppDispatch();
  const { focusedFolder, loadFolderContent } = useDrive();
  const folderUploads = useAppSelector((state) => state.drive.folderUploads);
  const { limit } = useAppSelector((state) => state.storage);
  const usage = useAppSelector(storageSelectors.usage);
  const maxUploadFileSize = useAppSelector(storageSelectors.maxUploadFileSize);
  const hasShownEmptyFileNoticeRef = useRef(false);
  const backendOversizedFilesRef = useRef<{ name: string }[]>([]);

  const handleEmptyFileSkipped = () => {
    if (!hasShownEmptyFileNoticeRef.current) {
      hasShownEmptyFileNoticeRef.current = true;
      notificationsService.show({
        type: NotificationType.Warning,
        text1: strings.messages.emptyFileSkippedDuringFolderUpload,
      });
    }
  };

  const handleOversizedFileSkipped = (fileName: string) => {
    backendOversizedFilesRef.current.push({ name: fileName });
  };

  const uploadFolderFile = async (
    fileNode: FolderTreeNode,
    parentUuid: string,
    signal: AbortSignal,
    uploadId: string,
  ): Promise<void> => {
    const isAndroidContent = Platform.OS === 'android' && fileNode.uri.startsWith('content://');
    if (isAndroidContent) {
      await uploadFolderFileAndroid(
        fileNode,
        parentUuid,
        signal,
        uploadId,
        uploadAndCreateFileEntry,
        handleEmptyFileSkipped,
        handleOversizedFileSkipped,
      );
      return;
    }
    await uploadFolderFileIOS(
      fileNode,
      parentUuid,
      signal,
      uploadAndCreateFileEntry,
      handleEmptyFileSkipped,
      handleOversizedFileSkipped,
    );
  };

  const collisionResolverRef = useRef<((action: NameCollisionAction | null) => void) | null>(null);
  const [collisionState, setCollisionState] = useState<{
    isOpen: boolean;
    folderName: string;
    existingFolderUuid: string;
  }>({ isOpen: false, folderName: '', existingFolderUuid: '' });

  const waitForCollisionResolution = (
    folderName: string,
    existingFolderUuid: string,
  ): Promise<NameCollisionAction | null> => {
    return new Promise((resolve) => {
      collisionResolverRef.current = resolve;
      setCollisionState({ isOpen: true, folderName, existingFolderUuid });
    });
  };

  const closedCollisionState = { isOpen: false, folderName: '', existingFolderUuid: '' };

  const handleCollisionConfirm = (action: NameCollisionAction) => {
    setCollisionState(closedCollisionState);
    collisionResolverRef.current?.(action);
  };

  const handleCollisionClose = () => {
    setCollisionState(closedCollisionState);
    collisionResolverRef.current?.(null);
  };

  const resolveCollision = async (pickedName: string, parentUuid: string): Promise<string | null> => {
    const { existentFolders } = await driveFolderService.checkDuplicatedFolders(parentUuid, [pickedName]);
    if (existentFolders.length === 0) return pickedName;
    const existing = existentFolders[0];
    const action = await waitForCollisionResolution(pickedName, existing.uuid);
    if (action === null) return null;
    if (action === 'replace') {
      await driveTrashService.moveToTrash([{ uuid: existing.uuid, type: 'folder' }]);
      return pickedName;
    }
    return getUniqueFolderName(pickedName, parentUuid);
  };

  const handleUploadFolder = async () => {
    dispatch(uiActions.setShowUploadFileModal(false));
    hasShownEmptyFileNoticeRef.current = false;
    backendOversizedFilesRef.current = [];
    await dispatch(storageThunks.ensureMaxUploadFileSizeFresh()).unwrap();

    const uploadId = uuid.v4().toString();
    const abortController = new AbortController();
    let pickedFolderName = '';

    try {
      // 1. Pick folder
      const picked = await folderUploadService.pickFolder();
      if (!picked) return;
      pickedFolderName = picked.name;
      logger.info(`[useFolderUpload][${uploadId}] Folder: "${picked.name}" (${picked.uri})`);

      const startedAt = Date.now();
      dispatch(
        driveActions.addFolderUpload({
          uploadId,
          folderName: picked.name,
          totalFiles: 0,
          uploadedFiles: 0,
          failedFiles: 0,
          status: 'scanning',
          startedAt,
        }),
      );
      folderUploadCancellationService.register(uploadId, abortController);

      // 2. Traverse
      let lastScanDispatchDate = 0;
      const tree = await folderTraversalService.traverseFolder(picked.uri, abortController.signal, (fileCount) => {
        const now = Date.now();
        const hasIntervalElapsed = now - lastScanDispatchDate >= MIN_PROGRESS_DISPATCH_INTERVAL;
        if (hasIntervalElapsed && !abortController.signal.aborted) {
          lastScanDispatchDate = now;
          dispatch(driveActions.updateFolderUpload({ uploadId, totalFiles: fileCount }));
        }
      });
      dispatch(driveActions.updateFolderUpload({ uploadId, totalFiles: tree.files.length }));
      throwIfScanCancelled(abortController.signal);
      logger.info(`[useFolderUpload][${uploadId}] Tree: ${tree.files.length} files, ${tree.dirs.length} dirs`);

      // 3. Cloud quota check
      const totalSize = tree.files.reduce((sum, file) => sum + file.size, 0);
      const isUnlimited = limit >= INFINITE_PLAN;
      if (!isUnlimited && usage + totalSize > limit) {
        dispatch(uiActions.setShowRunOutSpaceModal(true));
        return;
      }

      // 3.1. Per-file size limit: warn upfront and skip oversized files; valid files still upload.
      const oversizedFiles = filterOversizedFromTree(tree, maxUploadFileSize, dispatch);
      if (oversizedFiles.length > 0 && tree.files.length === 0) return;

      // 4. Device space check
      if (tree.files.length > 0) {
        const requiredSpace = getFolderUploadRequiredSpace({
          fileSizes: tree.files.map((file) => file.size),
          concurrentUploads: FOLDER_UPLOAD_CONCURRENCY,
          concurrentMultipartUploads: FOLDER_MULTIPART_UPLOAD_CONCURRENCY,
          multipartThreshold: MAX_SIZE_FOR_SINGLE_UPLOAD,
        });
        const freeSpaceMultiplier =
          Platform.OS === 'android' ? UPLOAD_FREE_SPACE_MULTIPLIER : IOS_FOLDER_UPLOAD_FREE_SPACE_MULTIPLIER;
        const hasDeviceSpace = await fileSystemService
          .checkAvailableStorage(requiredSpace, freeSpaceMultiplier)
          .catch(() => true);
        if (!hasDeviceSpace) {
          dispatch(uiActions.setShowNotEnoughDeviceSpaceModal(true));
          return;
        }
      }

      if (!focusedFolder?.uuid) {
        throw new Error('No focused folder UUID');
      }

      // 5. Name collision check
      const resolvedName = await resolveCollision(picked.name, focusedFolder.uuid);
      if (resolvedName === null) return;
      picked.name = resolvedName;

      // 5. Create the root folder (merge if already exists)
      const rootFolderUuid = await createFolderWithMerge(focusedFolder.uuid, picked.name);
      logger.info(`[useFolderUpload][${uploadId}] Root folder "${picked.name}" - ${rootFolderUuid}`);

      dispatch(
        driveActions.updateFolderUpload({
          uploadId,
          totalFiles: tree.files.length,
          status: 'uploading',
        }),
      );

      // 6. Log upload start
      analytics.track(DriveAnalyticsEvent.FolderUploadStarted, {
        fileCount: tree.files.length,
        folderDepth: getMaxDepth(tree.dirs),
        totalSizeBytes: totalSize,
        platform: Platform.OS,
        concurrentUploads: Object.keys(folderUploads).length + 1,
      });

      // 7. Run orchestration — throttle progress dispatches to max 1 per 300ms
      let lastDispatchDate = 0;
      const result = await uploadFolderContents({
        tree,
        rootParentUuid: rootFolderUuid,
        signal: abortController.signal,
        onProgress: (uploaded, failed) => {
          const now = Date.now();
          const differenceBetweenLastDispatch = now - lastDispatchDate;
          const shouldDispatchProgress = differenceBetweenLastDispatch >= MIN_PROGRESS_DISPATCH_INTERVAL;
          if (shouldDispatchProgress) {
            lastDispatchDate = now;
            dispatch(driveActions.updateFolderUpload({ uploadId, uploadedFiles: uploaded, failedFiles: failed }));
          }
        },
        uploadFile: (fileNode, parentUuid, signal) => uploadFolderFile(fileNode, parentUuid, signal, uploadId),
      });

      logger.info(
        `[useFolderUpload][${uploadId}] Folder upload done: ${result.uploadedFiles}/${result.totalFiles}, failed=${result.failedFiles}, cancelled=${result.cancelled}`,
      );

      // 8. Log upload completed
      analytics.track(DriveAnalyticsEvent.FolderUploadCompleted, {
        durationMs: Date.now() - startedAt,
        uploadedFiles: result.uploadedFiles,
        failedFiles: result.failedFiles,
        totalFiles: result.totalFiles,
        cancelled: result.cancelled,
        successRate: result.totalFiles > 0 ? result.uploadedFiles / result.totalFiles : 1,
      });

      // 9. If the backend rejected any files for exceeding the size limit (e.g. the
      // upfront check used a stale limit), surface the same modal used by the pre-filter,
      const backendOversizedFiles = backendOversizedFilesRef.current;
      if (backendOversizedFiles.length > 0) {
        const allOversizedFiles = [...oversizedFiles, ...backendOversizedFiles];
        notifyFilesExcludedBySize(allOversizedFiles, dispatch);
      }

      // 10. Display result — include files skipped by the upfront size check in the totals.
      const preSkippedCount = oversizedFiles.length;
      showFolderUploadResult(
        {
          ...result,
          totalFiles: result.totalFiles + preSkippedCount,
          skippedFiles: result.skippedFiles + preSkippedCount,
        },
        picked.name,
      );
    } catch (err) {
      if (abortController.signal.aborted) {
        notificationsService.show({ type: NotificationType.Info, text1: strings.messages.folderUploadCancelled });
        return;
      }
      const error = err as Error;
      errorService.reportError(error);
      analytics.track(DriveAnalyticsEvent.FolderUploadError, {
        errorType: error.name,
        errorMessage: error.message,
      });
      const notificationMessage =
        err instanceof FolderReadError
          ? (strings.formatString(
              strings.errors.folderReadFailed,
              err.folderPath ? `${pickedFolderName}/${err.folderPath}` : pickedFolderName,
            ) as string)
          : errorService.castError(error, 'upload').message;
      notificationsService.show({ type: NotificationType.Error, text1: notificationMessage });
    } finally {
      folderUploadCancellationService.clear(uploadId);
      dispatch(driveActions.removeFolderUpload(uploadId));
      dispatch(driveThunks.loadUsageThunk());
      if (focusedFolder?.uuid) {
        loadFolderContent(focusedFolder.uuid, { pullFrom: ['network'], resetPagination: true });
      }
    }
  };

  const nameCollisionModal: FolderUploadCollisionModalState = {
    isOpen: collisionState.isOpen,
    folderName: collisionState.folderName,
    onConfirm: handleCollisionConfirm,
    onClose: handleCollisionClose,
  };

  return { handleUploadFolder, nameCollisionModal };
};
