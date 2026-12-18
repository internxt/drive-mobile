import { logger } from '@internxt-mobile/services/common';
import { EmptyFileNotAllowedError } from '@internxt-mobile/services/drive/file/utils/emptyFileErrors';
import { FileSizeExceededError } from '@internxt-mobile/services/drive/file/utils/fileSizeErrors';
import pLimit from 'p-limit';
import { AbortError } from '../../../network/errors';
import { MAX_SIZE_FOR_SINGLE_UPLOAD } from '../../../network/uploadLimits';
import { FolderTree, FolderTreeNode, FolderUploadResult, UploadFileCallback } from '../../../types/drive/folderUpload';
import { getErrorStatus, isServerError } from '../../common/httpErrorStatus';
import { HTTP_CONFLICT, HTTP_NOT_FOUND } from '../../common/httpStatusCodes';
import { retryWithBackoff } from '../../common/retryWithBackoff';
import { driveFolderService } from './driveFolder.service';

export const FOLDER_UPLOAD_CONCURRENCY = 6;
export const FOLDER_MULTIPART_UPLOAD_CONCURRENCY = 3;
const TAG = '[FolderOrchestration]';

const FOLDER_CREATE_RETRY_DELAYS_MS = [500, 1000, 2000];
const PATH_SEPARATOR_REGEX = /\//g;

const shouldRetryFolderCreation = (error: unknown): boolean =>
  getErrorStatus(error) === HTTP_NOT_FOUND || isServerError(error);

export interface UploadFolderContentsParams {
  tree: FolderTree;
  rootParentUuid: string;
  signal: AbortSignal;
  onProgress: (uploadedFiles: number, failedFiles: number) => void;
  uploadFile: UploadFileCallback;
}

/**
 * Creates a folder under `parentUuid`, returning its UUID.
 * - **409 Conflict**: merges transparently, returning the existing UUID.
 * - **404 Not Found** and server errors (5xx or no response): retries with exponential backoff
 *   ({@link FOLDER_CREATE_RETRY_DELAYS_MS}).
 * - Any other error is rethrown immediately.
 */
export const createFolderWithMerge = async (parentUuid: string, folderName: string): Promise<string> => {
  try {
    const folder = await retryWithBackoff(() => driveFolderService.createFolder(parentUuid, folderName), {
      delaysMs: FOLDER_CREATE_RETRY_DELAYS_MS,
      shouldRetry: shouldRetryFolderCreation,
      context: `${TAG} Folder "${folderName}"`,
    });
    logger.info(TAG, `Created folder "${folderName}" - ${folder.uuid}`);
    return folder.uuid;
  } catch (error) {
    if (getErrorStatus(error) !== HTTP_CONFLICT) {
      throw error;
    }
    logger.info(TAG, `Folder "${folderName}" already exists — merging`);
    const { existentFolders } = await driveFolderService.checkDuplicatedFolders(parentUuid, [folderName]);
    if (existentFolders[0]?.uuid) {
      return existentFolders[0].uuid;
    }
    throw new Error(`Folder "${folderName}" conflict but not found in parent ${parentUuid}`);
  }
};

/**
 * Returns the maximum nesting depth across `dirs`, or `0` if empty.
 */
export const getMaxDepth = (dirs: FolderTreeNode[]): number => {
  if (dirs.length === 0) return 0;
  return dirs.reduce((max, dir) => {
    const depth = (dir.relativePath.match(PATH_SEPARATOR_REGEX) ?? []).length + 1;
    return Math.max(max, depth);
  }, 0);
};

/**
 * Orchestrates concurrent folder creation and parallel file uploads.
 * Expects `tree` in depth-first pre-order.
 * - Each folder's `Promise<uuid>` chains only to its parent.
 * - Files upload with max concurrency of {@link FOLDER_UPLOAD_CONCURRENCY}, each awaiting only its parent's Promise.
 * - Files above the single-upload size (multipart) also share a smaller limit of {@link FOLDER_MULTIPART_UPLOAD_CONCURRENCY}.
 * - Individual failures don't abort the rest.
 * - `signal` is checked at each checkpoint for responsive cancellation.
 *
 * @returns Counts of uploaded/failed files and folders, plus cancellation flag.
 */
export const uploadFolderContents = async ({
  tree,
  rootParentUuid,
  signal,
  onProgress,
  uploadFile,
}: UploadFolderContentsParams): Promise<FolderUploadResult> => {
  const totalFiles = tree.files.length;
  const totalFolders = tree.dirs.length;

  let createdFolders = 0;
  let failedFolders = 0;

  const folderCreationPromises = new Map<string, Promise<string>>();
  folderCreationPromises.set('', Promise.resolve(rootParentUuid));

  for (const directory of tree.dirs) {
    const parentPromise = folderCreationPromises.get(directory.parentPath);
    if (!parentPromise) {
      logger.warn(TAG, `Missing parent promise for "${directory.relativePath}" — skipping subtree`);
      failedFolders++;
      folderCreationPromises.set(
        directory.relativePath,
        Promise.reject(new Error(`Parent not found: ${directory.parentPath}`)),
      );
      continue;
    }
    const folderPromise = parentPromise.then(async (parentUuid) => {
      if (signal.aborted) throw new AbortError();
      const uuid = await createFolderWithMerge(parentUuid, directory.name);
      createdFolders++;
      return uuid;
    });
    folderPromise.catch((err) => {
      if ((err as Error)?.name !== AbortError.errorName) failedFolders++;
    });
    folderCreationPromises.set(directory.relativePath, folderPromise);
  }

  if (totalFiles === 0) {
    await Promise.allSettled(folderCreationPromises.values());
    return {
      totalFiles: 0,
      uploadedFiles: 0,
      failedFiles: 0,
      skippedFiles: 0,
      totalFolders,
      createdFolders,
      failedFolders,
      cancelled: signal.aborted,
    };
  }

  let uploadedFiles = 0;
  let failedFiles = 0;
  let skippedFiles = 0;
  let wasCancelled = false;
  const uploadLimit = pLimit(FOLDER_UPLOAD_CONCURRENCY);
  const multipartUploadLimit = pLimit(FOLDER_MULTIPART_UPLOAD_CONCURRENCY);

  await Promise.allSettled(
    tree.files.map((file) => {
      const uploadTask = async () => {
        if (signal.aborted) {
          wasCancelled = true;
          return;
        }

        const parentPromise = folderCreationPromises.get(file.parentPath);
        if (!parentPromise) {
          logger.error(TAG, `No parent promise for file "${file.relativePath}" — skipping`);
          failedFiles++;
          onProgress(uploadedFiles, failedFiles);
          return;
        }

        try {
          const parentUuid = await parentPromise;
          if (signal.aborted) {
            wasCancelled = true;
            return;
          }

          await uploadFile(file, parentUuid, signal);
          uploadedFiles++;
          logger.info(TAG, `created: "${file.relativePath}" (${uploadedFiles}/${totalFiles})`);
        } catch (err) {
          const error = err as Error;
          if (error.name === AbortError.errorName) {
            wasCancelled = true;
          } else if (err instanceof EmptyFileNotAllowedError) {
            skippedFiles++;
            logger.info(TAG, `skipped empty file: "${file.relativePath}" (plan restriction)`);
          } else if (err instanceof FileSizeExceededError) {
            skippedFiles++;
            logger.info(TAG, `skipped oversized file: "${file.relativePath}" (plan restriction)`);
          } else {
            failedFiles++;
            logger.error(TAG, `failed creation: "${file.relativePath}": ${error.message}`);
          }
        }

        onProgress(uploadedFiles, failedFiles);
      };

      if (file.size > MAX_SIZE_FOR_SINGLE_UPLOAD) {
        return multipartUploadLimit(() => uploadLimit(uploadTask));
      }
      return uploadLimit(uploadTask);
    }),
  );

  return {
    totalFiles,
    uploadedFiles,
    failedFiles,
    skippedFiles,
    totalFolders,
    createdFolders,
    failedFolders,
    cancelled: wasCancelled,
  };
};
