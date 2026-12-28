import { EncryptionVersion } from '@internxt/sdk/dist/drive/storage/types';
import * as MediaLibrary from 'expo-media-library/legacy';
import { Platform } from 'react-native';
import { getEnvironmentConfigFromUser } from 'src/lib/network';
import { uploadFile } from 'src/network/upload';
import { constants } from 'src/services/AppService';
import asyncStorageService from 'src/services/AsyncStorageService';
import { HTTP_BAD_REQUEST, HTTP_CONFLICT } from 'src/services/common/httpStatusCodes';
import { isThumbnailSupported } from 'src/services/common/media/thumbnail.constants';
import { generateThumbnail } from 'src/services/common/media/thumbnail.generation';
import { uploadService } from 'src/services/common/network/upload/upload.service';
import fileSystemService from 'src/services/FileSystemService';
import { logger } from '../common';
import { uploadBurstMembersForExistingRepresentative, uploadBurstMembersIfBurst } from './burst/BurstUploadHandler';
import { AssetOnlyInICloudError, BucketUploadError, DeviceStorageFullError, FileAlreadyExistsError } from './errors';
import { getPairedVideoPlainNameFromPhoto, isLivePhotoAsset } from './livePhoto.constants';
import { downloadOriginal, exportLivePhotoComponents } from './LivePhotoNativeModule';
import { getExportBlockReason } from './nativeExportErrors';
import { photoBackupFolders } from './PhotoBackupFolders';
import { photoMediaLibraryService } from './PhotoMediaLibraryService';
import {
  ANDROID_CONTENT_URI_SCHEME,
  ICLOUD_URI_SCHEME,
  extractExtensionFromContentUri,
  splitFileNameAndExtension,
  stripFileScheme,
  stripFileSchemeAndFragment,
} from './PhotoUploadService.utils';

const TEMP_FILE_PREFIX = 'photo_upload_';

export interface UploadCredentials {
  bucketId: string;
  encryptionKey: string;
  bridgeUser: string;
  bridgePass: string;
}

interface FileUploadResult {
  fileId: string;
  bucketId: string;
  fileSize: number;
  plainName: string;
  fileExtension: string;
  modificationIso: string;
  creationIso: string;
  folderUuid: string;
  localFilePath: string;
  thumbnailSource: string;
  tempPath?: string;
  credentials: UploadCredentials;
}

export interface PhotoUploadResult {
  photoUuid: string;
  pairedVideoUuid?: string;
  burst?: { burstId: string; memberUuids: string[] };
  /**
   * Thumbnail/content refs already computed by this upload/replace call. Undefined whenever
   * this call didn't generate them itself (e.g. the `FileAlreadyExistsError` recovery path, or a
   * failed thumbnail upload).
   */
  thumbnail?: UploadedThumbnailRef;
  contentFileId?: string;
  bucketId?: string;
  /** uuid of the day folder the asset landed in, so `cloud_asset` can be written without a fetch. */
  folderUuid?: string;
}

/**
 * Domain events emitted during an upload, opaque to PhotoUploadQueue. Lets sub-features (burst,
 * paired video, ...) report progress without growing the queue/service interfaces with feature-named
 * callbacks.
 */
export type PhotoUploadEvent = { type: 'burst-member-total'; total: number } | { type: 'burst-member-uploaded' };

interface UploadOptions {
  onProgress?: (ratio: number) => void;
  signal?: AbortSignal;
  onEvent?: (event: PhotoUploadEvent) => void;
  /**
   * iOS only. When false, an asset that is only in iCloud throws `AssetOnlyInICloudError`. When true, it throws
   * `DeviceStorageFullError` if it doesn't fit in the device. Defaults to true.
   */
  shouldDownloadFromICloud?: boolean;
}

interface ReplaceOptions extends UploadOptions {
  existingPairedVideoRemoteFileId?: string;
}

/** Throws the matching error when the native failure means that the asset has to wait. */
const throwIfUploadIsBlocked = (assetId: string, error: unknown, wasDownloadAllowed: boolean): void => {
  const blockReason = getExportBlockReason(error, wasDownloadAllowed);
  if (blockReason === 'icloud_only') {
    throw new AssetOnlyInICloudError(assetId);
  }
  if (blockReason === 'device_storage') {
    throw new DeviceStorageFullError(assetId);
  }
};

const resolveLocalPath = async (
  asset: MediaLibrary.Asset,
  shouldDownloadFromICloud: boolean,
): Promise<{ localPath: string; tempPath?: string; thumbnailUri?: string }> => {
  if (Platform.OS === 'ios') {
    const readAssetInfo = () =>
      photoMediaLibraryService.getAssetInfo(asset.id, { shouldDownloadFromNetwork: shouldDownloadFromICloud });
    const isLocalFile = (uri: string | undefined) => !!uri && !uri.startsWith(ICLOUD_URI_SCHEME);

    let assetInfo = await readAssetInfo();
    if (shouldDownloadFromICloud && !isLocalFile(assetInfo.localUri ?? asset.uri)) {
      // getAssetInfo resolves without a file when the download fails, so the reason has to be asked for.
      try {
        await downloadOriginal(asset.id);
      } catch (downloadError) {
        logger.warn(`[PhotoUploadService] ${asset.id} could not be downloaded from iCloud: ${downloadError}`);
        throwIfUploadIsBlocked(asset.id, downloadError, shouldDownloadFromICloud);
        throw downloadError;
      }
      assetInfo = await readAssetInfo();
    }

    const rawUri = assetInfo.localUri ?? asset.uri;
    if (!isLocalFile(rawUri)) {
      if (!shouldDownloadFromICloud && assetInfo.isNetworkAsset) {
        throw new AssetOnlyInICloudError(asset.id);
      }
      throw new Error(`Asset ${asset.id} has no local URI — may be stored in iCloud`);
    }

    if (!shouldDownloadFromICloud && assetInfo.isNetworkAsset) {
      logger.warn(`[PhotoUploadService] ${asset.id} has a local file but iOS reports its original is in iCloud`);
    }

    // Videos in the Photos Library are only accessible via PHAsset URI (ph://) for
    // AVFoundation-based operations like thumbnail generation. Direct /var/mobile/Media/DCIM/
    // paths fail with NSCocoaErrorDomain 257 (no permission) when passed to AVAssetImageGenerator.
    return { localPath: stripFileSchemeAndFragment(rawUri), thumbnailUri: asset.uri };
  }

  const uri = asset.uri;
  if (uri.startsWith(ANDROID_CONTENT_URI_SCHEME)) {
    const ext = extractExtensionFromContentUri(uri);
    const tempPath = `${fileSystemService.getCacheDir()}/${TEMP_FILE_PREFIX}${asset.id}.${ext}`;
    await fileSystemService.copyFile(uri, tempPath);
    return { localPath: tempPath, tempPath };
  }
  return { localPath: stripFileScheme(uri) };
};

interface UploadSingleFileParams {
  localFilePath: string;
  folderUuid: string;
  plainName: string;
  fileExtension: string;
  creationIso: string;
  modificationIso: string;
  credentials: UploadCredentials;
  onProgress?: (ratio: number) => void;
  signal?: AbortSignal;
}

const toBucketUploadError = (uploadError: unknown, fileName: string): BucketUploadError => {
  const reason = uploadError instanceof Error ? uploadError.message : String(uploadError);
  return new BucketUploadError(fileName, reason, (uploadError as { status?: number } | undefined)?.status);
};

/**
 * Same as `uploadSingleFile`, plus the bucket file id of the uploaded content. `contentFileId` is
 * undefined when a file with the same name already existed in the folder and nothing was uploaded.
 */
const uploadSingleFileWithContentId = async (
  params: UploadSingleFileParams,
): Promise<{ uuid: string; contentFileId?: string }> => {
  const {
    localFilePath,
    folderUuid,
    plainName,
    fileExtension,
    creationIso,
    modificationIso,
    credentials,
    onProgress,
    signal,
  } = params;
  const { bucketId, encryptionKey, bridgeUser, bridgePass } = credentials;

  const fileStat = await fileSystemService.stat(localFilePath);

  const { existentFiles } = await uploadService.checkFileExistence(folderUuid, [{ plainName, type: fileExtension }]);
  if (existentFiles.length > 0) {
    return { uuid: existentFiles[0].uuid };
  }

  let fileId: string;
  try {
    fileId = await uploadFile(
      localFilePath,
      bucketId,
      encryptionKey,
      constants.BRIDGE_URL,
      { user: bridgeUser, pass: bridgePass },
      { notifyProgress: onProgress, signal },
    );
  } catch (uploadError) {
    if (uploadError instanceof Error && uploadError.name !== 'Error') throw uploadError;
    throw toBucketUploadError(uploadError, `${plainName}.${fileExtension}`);
  }

  const { uuid, isExistingEntry } = await createFileEntryOrFetchExisting({
    fileId,
    type: fileExtension,
    size: fileStat.size,
    plainName,
    bucket: bucketId,
    folderUuid,
    modificationTime: modificationIso,
    creationTime: creationIso,
  });
  return isExistingEntry ? { uuid } : { uuid, contentFileId: fileId };
};

export const uploadSingleFile = async (params: UploadSingleFileParams): Promise<string> =>
  (await uploadSingleFileWithContentId(params)).uuid;

const uploadAssetToBucket = async (
  asset: MediaLibrary.Asset,
  deviceId: string,
  photosBucket: string,
  onProgress: UploadOptions['onProgress'],
  signal: AbortSignal | undefined,
  shouldDownloadFromICloud: boolean,
): Promise<FileUploadResult> => {
  const { localPath: localFilePath, tempPath, thumbnailUri } = await resolveLocalPath(asset, shouldDownloadFromICloud);

  const createdDate = new Date(asset.creationTime);
  const creationIso = createdDate.toISOString();
  const modificationIso = new Date(asset.modificationTime).toISOString();

  const { plainName, fileExtension } = splitFileNameAndExtension(asset.filename);

  const [fileStat, user, folderUuid] = await Promise.all([
    fileSystemService.stat(localFilePath),
    asyncStorageService.getUser(),
    photoBackupFolders.getOrCreateFolderForDate(deviceId, createdDate),
  ]);
  const { encryptionKey, bridgeUser, bridgePass } = getEnvironmentConfigFromUser(user);
  const bucketId = photosBucket;

  const { existentFiles } = await uploadService.checkFileExistence(folderUuid, [{ plainName, type: fileExtension }]);
  if (existentFiles.length > 0) {
    await cleanupTempFile(tempPath);
    throw new FileAlreadyExistsError(`${plainName}.${fileExtension}`, existentFiles[0].uuid, folderUuid);
  }

  let fileId: string;
  try {
    fileId = await uploadFile(
      localFilePath,
      bucketId,
      encryptionKey,
      constants.BRIDGE_URL,
      { user: bridgeUser, pass: bridgePass },
      { notifyProgress: onProgress, signal },
    );
  } catch (uploadError) {
    await cleanupTempFile(tempPath);
    if (uploadError instanceof Error && uploadError.name !== 'Error') {
      throw uploadError;
    }
    throw toBucketUploadError(uploadError, asset.filename);
  }

  return {
    fileId,
    bucketId,
    fileSize: fileStat.size,
    plainName,
    fileExtension,
    modificationIso,
    creationIso,
    folderUuid,
    localFilePath,
    thumbnailSource: thumbnailUri ?? localFilePath,
    tempPath,
    credentials: { bucketId, encryptionKey, bridgeUser, bridgePass },
  };
};

const isDeletedOrTrashedError = (error: unknown): boolean => {
  const status = (error as { status?: unknown })?.status;
  return status === HTTP_BAD_REQUEST;
};

const cleanupTempFile = async (tempPath?: string): Promise<void> => {
  if (!tempPath) return;
  await fileSystemService.unlinkIfExists(tempPath);
};

export interface UploadedThumbnailRef {
  bucketId: string;
  bucketFile: string;
  type: string;
  /** Local path of the generated thumbnail file. Only set when `keepTempFile` is true. */
  localPath?: string;
}

export const uploadThumbnailForAsset = async (
  localFilePath: string,
  fileExtension: string,
  fileUuid: string,
  credentials: UploadCredentials,
  keepTempFile = false,
): Promise<UploadedThumbnailRef | null> => {
  if (!isThumbnailSupported(fileExtension)) return null;

  let thumbnailPath: string | undefined;
  let succeeded = false;
  try {
    const thumbnail = await generateThumbnail(localFilePath, fileExtension);
    thumbnailPath = thumbnail.path;

    const thumbnailFileId = await uploadFile(
      thumbnail.path,
      credentials.bucketId,
      credentials.encryptionKey,
      constants.BRIDGE_URL,
      { user: credentials.bridgeUser, pass: credentials.bridgePass },
      {},
    );

    await uploadService.createThumbnailEntry({
      fileUuid,
      type: thumbnail.type,
      size: thumbnail.size,
      maxWidth: thumbnail.width,
      maxHeight: thumbnail.height,
      bucketId: credentials.bucketId,
      bucketFile: thumbnailFileId,
      encryptVersion: EncryptionVersion.Aes03,
    });

    succeeded = true;
    return {
      bucketId: credentials.bucketId,
      bucketFile: thumbnailFileId,
      type: thumbnail.type,
      localPath: keepTempFile ? thumbnailPath : undefined,
    };
  } catch (err) {
    logger.error(`Failed to upload thumbnail for file ${fileUuid} (ext=${fileExtension}, path=${localFilePath}):`, err);
    return null;
  } finally {
    if (!keepTempFile || !succeeded) {
      await cleanupTempFile(thumbnailPath);
    }
  }
};

const createFileEntryOrFetchExisting = async (params: {
  fileId: string;
  type: string;
  size: number;
  plainName: string;
  bucket: string;
  folderUuid: string;
  modificationTime: string;
  creationTime: string;
}): Promise<{ uuid: string; isExistingEntry: boolean }> => {
  const { plainName, type, folderUuid } = params;
  try {
    const driveFile = await uploadService.createFileEntry({
      ...params,
      encryptVersion: EncryptionVersion.Aes03,
    });
    return { uuid: driveFile.uuid, isExistingEntry: false };
  } catch (err) {
    if ((err as { status?: number })?.status !== HTTP_CONFLICT) {
      throw err;
    }
    const { existentFiles } = await uploadService.checkFileExistence(folderUuid, [{ plainName, type }]);
    if (!existentFiles[0]?.uuid) {
      throw err;
    }
    return { uuid: existentFiles[0].uuid, isExistingEntry: true };
  }
};

const uploadPairedVideo = async (params: {
  videoLocalPath: string;
  videoFileName: string;
  photoPlainName: string;
  folderUuid: string;
  creationIso: string;
  modificationIso: string;
  credentials: UploadCredentials;
  signal?: AbortSignal;
}): Promise<string | null> => {
  const {
    videoLocalPath,
    videoFileName,
    photoPlainName,
    folderUuid,
    creationIso,
    modificationIso,
    credentials,
    signal,
  } = params;
  const { fileExtension } = splitFileNameAndExtension(videoFileName);
  const pairedVideoPlainName = getPairedVideoPlainNameFromPhoto(photoPlainName);
  try {
    return await uploadSingleFile({
      localFilePath: videoLocalPath,
      folderUuid,
      plainName: pairedVideoPlainName,
      fileExtension,
      creationIso,
      modificationIso,
      credentials,
      signal,
    });
  } catch (err) {
    logger.error(`[PhotoUploadService] Failed to upload Live Photo paired video for photo "${photoPlainName}":`, err);
    return null;
  }
};

/**
 * Uploads a file's bytes and swaps them into an existing Drive entry, falling back to creating
 * a new entry if the existing one was deleted or trashed.
 * @param params.localFilePath - Path of the local file to upload.
 * @param params.thumbnailSource - Path/URI to generate the thumbnail from. Without it, no thumbnail is uploaded.
 * @param params.existingRemoteFileId - UUID of the Drive entry to replace.
 * @param params.plainName - File name without extension.
 * @param params.fileExtension - File extension, without the leading dot.
 * @param params.fileSize - Size of the local file, in bytes.
 * @param params.folderUuid - Destination folder UUID, used only if a new entry has to be created.
 * @param params.bucketId - Network bucket to upload the bytes to.
 * @param params.modificationIso - Asset modification time, ISO 8601.
 * @param params.creationIso - Asset creation time, ISO 8601.
 * @param params.credentials - Encryption key and bridge credentials for the upload.
 * @param params.onProgress - Called with the upload progress ratio (0-1).
 * @param params.signal - Aborts the upload when triggered.
 * @returns UUID of the replaced or newly created Drive entry, plus the content/thumbnail refs
 *   this call generated. `thumbnail` is null when there is no `thumbnailSource`.
 *   `folderUuid` is set only when the content ends up in another entry of `folderUuid`, new or reused.
 */
const replaceRemoteFile = async (params: {
  localFilePath: string;
  thumbnailSource?: string;
  existingRemoteFileId: string;
  plainName: string;
  fileExtension: string;
  fileSize: number;
  folderUuid: string;
  bucketId: string;
  modificationIso: string;
  creationIso: string;
  credentials: UploadCredentials;
  onProgress?: (ratio: number) => void;
  signal?: AbortSignal;
}): Promise<{
  photoUuid: string;
  contentFileId: string;
  bucketId: string;
  thumbnail: UploadedThumbnailRef | null;
  folderUuid?: string;
}> => {
  const {
    localFilePath,
    thumbnailSource,
    existingRemoteFileId,
    plainName,
    fileExtension,
    fileSize,
    folderUuid,
    bucketId,
    modificationIso,
    creationIso,
    credentials,
    onProgress,
    signal,
  } = params;

  let fileId: string;
  try {
    fileId = await uploadFile(
      localFilePath,
      bucketId,
      credentials.encryptionKey,
      constants.BRIDGE_URL,
      { user: credentials.bridgeUser, pass: credentials.bridgePass },
      { notifyProgress: onProgress, signal },
    );
  } catch (uploadError) {
    if (uploadError instanceof Error && uploadError.name !== 'Error') {
      throw uploadError;
    }
    throw toBucketUploadError(uploadError, `${plainName}.${fileExtension}`);
  }

  let photoUuid = existingRemoteFileId;
  let createdFolderUuid: string | undefined;
  let thumbnail: UploadedThumbnailRef | null;
  try {
    await uploadService.replaceFileEntry(existingRemoteFileId, { fileId, size: fileSize });
    thumbnail = thumbnailSource
      ? await uploadThumbnailForAsset(thumbnailSource, fileExtension, existingRemoteFileId, credentials)
      : null;
  } catch (replaceError) {
    if (!isDeletedOrTrashedError(replaceError)) {
      logger.error(`Failed to replace file entry for ${existingRemoteFileId}:`, replaceError);
      throw replaceError;
    }
    const { uuid: recreatedFileUuid, isExistingEntry } = await createFileEntryOrFetchExisting({
      fileId,
      type: fileExtension,
      size: fileSize,
      plainName,
      bucket: bucketId,
      folderUuid,
      modificationTime: modificationIso,
      creationTime: creationIso,
    });
    if (isExistingEntry) {
      await uploadService.replaceFileEntry(recreatedFileUuid, { fileId, size: fileSize });
    }
    thumbnail = thumbnailSource
      ? await uploadThumbnailForAsset(thumbnailSource, fileExtension, recreatedFileUuid, credentials)
      : null;
    photoUuid = recreatedFileUuid;
    createdFolderUuid = folderUuid;
  }

  return { photoUuid, contentFileId: fileId, bucketId, thumbnail, folderUuid: createdFolderUuid };
};

export interface PairedVideoUploadParams {
  videoLocalPath: string;
  videoFileName: string;
  photoPlainName: string;
  existingPairedVideoRemoteFileId?: string;
  folderUuid: string;
  creationIso: string;
  modificationIso: string;
  credentials: UploadCredentials;
  signal?: AbortSignal;
}

/**
 * Puts the current content of a Live Photo video in Drive. Replaces the content of the existing video when
 * there is one (by id, or else by name in the folder) and uploads a new file otherwise.
 * @returns UUID of the video entry in Drive, which is new if the previous one was trashed.
 * @throws Any upload error, including cancellation.
 */
export const uploadCurrentPairedVideo = async (params: PairedVideoUploadParams): Promise<string> => {
  const {
    videoLocalPath,
    videoFileName,
    photoPlainName,
    existingPairedVideoRemoteFileId,
    folderUuid,
    creationIso,
    modificationIso,
    credentials,
    signal,
  } = params;
  const { fileExtension } = splitFileNameAndExtension(videoFileName);
  const plainName = getPairedVideoPlainNameFromPhoto(photoPlainName);

  const replaceVideoContent = async (existingRemoteFileId: string): Promise<string> => {
    const videoFileStat = await fileSystemService.stat(videoLocalPath);
    const { photoUuid: pairedVideoUuid } = await replaceRemoteFile({
      localFilePath: videoLocalPath,
      existingRemoteFileId,
      plainName,
      fileExtension,
      fileSize: videoFileStat.size,
      folderUuid,
      bucketId: credentials.bucketId,
      modificationIso,
      creationIso,
      credentials,
      signal,
    });
    return pairedVideoUuid;
  };

  if (existingPairedVideoRemoteFileId) {
    return replaceVideoContent(existingPairedVideoRemoteFileId);
  }
  const { uuid, contentFileId } = await uploadSingleFileWithContentId({
    localFilePath: videoLocalPath,
    folderUuid,
    plainName,
    fileExtension,
    creationIso,
    modificationIso,
    credentials,
    signal,
  });
  const isExistingFileReused = contentFileId === undefined;
  return isExistingFileReused ? replaceVideoContent(uuid) : uuid;
};

/**
 * Same as `uploadCurrentPairedVideo`, but logs the error and resolves to null instead of throwing.
 */
const replacePairedVideo = async (params: PairedVideoUploadParams): Promise<string | null> => {
  try {
    return await uploadCurrentPairedVideo(params);
  } catch (err) {
    logger.error(
      `[PhotoUploadService] Failed to replace Live Photo paired video for photo "${params.photoPlainName}":`,
      err,
    );
    return null;
  }
};

export const PhotoUploadService = {
  async upload(
    asset: MediaLibrary.Asset,
    deviceId: string,
    photosBucket: string,
    options: UploadOptions = {},
  ): Promise<PhotoUploadResult> {
    const { onProgress, signal, onEvent, shouldDownloadFromICloud = true } = options;
    const livePhoto = Platform.OS === 'ios' && isLivePhotoAsset(asset);

    if (livePhoto) {
      // TODO: duplicated in replace() — only the persist step differs (uploadSingleFile vs replaceFileEntry).
      // Extract to PhotoLiveUploadHandler or similar
      let components;
      try {
        components = await exportLivePhotoComponents(asset.id, shouldDownloadFromICloud);
      } catch (livePhotoErr) {
        throwIfUploadIsBlocked(asset.id, livePhotoErr, shouldDownloadFromICloud);
        logger.warn(
          `[PhotoUploadService] exportLivePhotoComponents failed, falling back to photo-only upload: ${livePhotoErr}`,
        );
        components = null;
      }

      if (components) {
        const photoLocalPath = stripFileSchemeAndFragment(components.photo.uri);
        const videoLocalPath = stripFileSchemeAndFragment(components.video.uri);

        try {
          const createdDate = new Date(asset.creationTime);
          const creationIso = createdDate.toISOString();
          const modificationIso = new Date(asset.modificationTime).toISOString();
          const { plainName, fileExtension } = splitFileNameAndExtension(asset.filename);

          const [user, folderUuid] = await Promise.all([
            asyncStorageService.getUser(),
            photoBackupFolders.getOrCreateFolderForDate(deviceId, createdDate),
          ]);
          const { encryptionKey, bridgeUser, bridgePass } = getEnvironmentConfigFromUser(user);
          const credentials: UploadCredentials = { bucketId: photosBucket, encryptionKey, bridgeUser, bridgePass };

          const { uuid: photoUuid, contentFileId } = await uploadSingleFileWithContentId({
            localFilePath: photoLocalPath,
            folderUuid,
            plainName,
            fileExtension,
            creationIso,
            modificationIso,
            credentials,
            onProgress,
            signal,
          });

          const thumbnail = await uploadThumbnailForAsset(asset.uri, fileExtension, photoUuid, credentials);

          const pairedVideoUuid = await uploadPairedVideo({
            videoLocalPath,
            videoFileName: components.video.fileName,
            photoPlainName: plainName,
            folderUuid,
            creationIso,
            modificationIso,
            credentials,
            signal,
          });

          return {
            photoUuid,
            pairedVideoUuid: pairedVideoUuid ?? undefined,
            thumbnail: thumbnail ?? undefined,
            contentFileId,
            bucketId: credentials.bucketId,
            folderUuid,
          };
        } finally {
          await cleanupTempFile(photoLocalPath);
          await cleanupTempFile(videoLocalPath);
        }
      }
    }

    let fileUploadResult: FileUploadResult;
    try {
      fileUploadResult = await uploadAssetToBucket(
        asset,
        deviceId,
        photosBucket,
        onProgress,
        signal,
        shouldDownloadFromICloud,
      );
    } catch (err) {
      if (err instanceof FileAlreadyExistsError) {
        logger.info(
          `[PhotoUploadService] FileAlreadyExists path — assetId=${asset.id} existingUuid=${err.existingUuid}`,
        );
        const burst = await uploadBurstMembersForExistingRepresentative({
          asset,
          deviceId,
          photosBucket,
          signal,
          uploadMember: uploadSingleFile,
          shouldDownloadFromICloud,
          onEvent,
        });
        return { photoUuid: err.existingUuid, ...(burst ? { burst } : {}), folderUuid: err.folderUuid };
      }
      throw err;
    }

    const {
      fileId,
      bucketId,
      fileSize,
      plainName,
      fileExtension,
      modificationIso,
      creationIso,
      folderUuid,
      thumbnailSource,
      tempPath,
      credentials,
    } = fileUploadResult;

    try {
      const { uuid: photoUuid, isExistingEntry } = await createFileEntryOrFetchExisting({
        fileId,
        type: fileExtension,
        size: fileSize,
        plainName,
        bucket: bucketId,
        folderUuid,
        modificationTime: modificationIso,
        creationTime: creationIso,
      });

      const thumbnail = await uploadThumbnailForAsset(thumbnailSource, fileExtension, photoUuid, credentials);

      logger.info(`[PhotoUploadService] BURST block reached — assetId=${asset.id} plainName=${plainName}`);
      const burst = await uploadBurstMembersIfBurst({
        assetId: asset.id,
        representativePlainName: plainName,
        folderUuid,
        creationIso,
        modificationIso,
        credentials,
        signal,
        uploadMember: uploadSingleFile,
        shouldDownloadFromICloud,
        onEvent,
      });

      return {
        photoUuid,
        ...(burst ? { burst } : {}),
        thumbnail: thumbnail ?? undefined,
        contentFileId: isExistingEntry ? undefined : fileId,
        bucketId,
        folderUuid,
      };
    } finally {
      await cleanupTempFile(tempPath);
    }
  },

  async replace(
    asset: MediaLibrary.Asset,
    existingRemoteFileId: string,
    deviceId: string,
    photosBucket: string,
    options: ReplaceOptions = {},
  ): Promise<PhotoUploadResult> {
    const { onProgress, signal, onEvent, existingPairedVideoRemoteFileId, shouldDownloadFromICloud = true } = options;
    const livePhoto = Platform.OS === 'ios' && isLivePhotoAsset(asset);

    if (livePhoto) {
      let components;
      try {
        components = await exportLivePhotoComponents(asset.id, shouldDownloadFromICloud);
      } catch (livePhotoErr) {
        throwIfUploadIsBlocked(asset.id, livePhotoErr, shouldDownloadFromICloud);
        logger.warn(
          `[PhotoUploadService] exportLivePhotoComponents failed during replace, falling back to photo-only: ${livePhotoErr}`,
        );
        components = null;
      }

      if (components) {
        const photoLocalPath = stripFileSchemeAndFragment(components.photo.uri);
        const videoLocalPath = stripFileSchemeAndFragment(components.video.uri);

        try {
          const createdDate = new Date(asset.creationTime);
          const creationIso = createdDate.toISOString();
          const modificationIso = new Date(asset.modificationTime).toISOString();
          const { plainName, fileExtension } = splitFileNameAndExtension(asset.filename);

          const photoFileStat = await fileSystemService.stat(photoLocalPath);
          const user = await asyncStorageService.getUser();
          const folderUuid = await photoBackupFolders.getOrCreateFolderForDate(deviceId, createdDate);
          const { encryptionKey, bridgeUser, bridgePass } = getEnvironmentConfigFromUser(user);
          const credentials: UploadCredentials = {
            bucketId: photosBucket,
            encryptionKey,
            bridgeUser,
            bridgePass,
          };

          const {
            photoUuid,
            contentFileId,
            bucketId,
            thumbnail,
            folderUuid: createdFolderUuid,
          } = await replaceRemoteFile({
            localFilePath: photoLocalPath,
            thumbnailSource: asset.uri,
            existingRemoteFileId,
            plainName,
            fileExtension,
            fileSize: photoFileStat.size,
            folderUuid,
            bucketId: photosBucket,
            modificationIso,
            creationIso,
            credentials,
            onProgress,
            signal,
          });

          const pairedVideoUuid = await replacePairedVideo({
            videoLocalPath,
            videoFileName: components.video.fileName,
            photoPlainName: plainName,
            existingPairedVideoRemoteFileId,
            folderUuid,
            creationIso,
            modificationIso,
            credentials,
            signal,
          });

          return {
            photoUuid,
            pairedVideoUuid: pairedVideoUuid ?? undefined,
            thumbnail: thumbnail ?? undefined,
            contentFileId,
            bucketId,
            folderUuid: createdFolderUuid,
          };
        } finally {
          await cleanupTempFile(photoLocalPath);
          await cleanupTempFile(videoLocalPath);
        }
      }
    }

    const {
      localPath: localFilePath,
      tempPath,
      thumbnailUri,
    } = await resolveLocalPath(asset, shouldDownloadFromICloud);

    const createdDate = new Date(asset.creationTime);
    const creationIso = createdDate.toISOString();
    const modificationIso = new Date(asset.modificationTime).toISOString();
    const { plainName, fileExtension } = splitFileNameAndExtension(asset.filename);

    const fileStat = await fileSystemService.stat(localFilePath);
    const user = await asyncStorageService.getUser();
    const folderUuid = await photoBackupFolders.getOrCreateFolderForDate(deviceId, createdDate);
    const { encryptionKey, bridgeUser, bridgePass } = getEnvironmentConfigFromUser(user);
    const credentials: UploadCredentials = { bucketId: photosBucket, encryptionKey, bridgeUser, bridgePass };

    try {
      const {
        photoUuid,
        contentFileId,
        bucketId,
        thumbnail,
        folderUuid: createdFolderUuid,
      } = await replaceRemoteFile({
        localFilePath,
        thumbnailSource: thumbnailUri ?? localFilePath,
        existingRemoteFileId,
        plainName,
        fileExtension,
        fileSize: fileStat.size,
        folderUuid,
        bucketId: photosBucket,
        modificationIso,
        creationIso,
        credentials,
        onProgress,
        signal,
      });

      const burst = await uploadBurstMembersIfBurst({
        assetId: asset.id,
        representativePlainName: plainName,
        folderUuid,
        creationIso,
        modificationIso,
        credentials,
        signal,
        uploadMember: uploadSingleFile,
        shouldDownloadFromICloud,
        onEvent,
      });

      return {
        photoUuid,
        ...(burst ? { burst } : {}),
        thumbnail: thumbnail ?? undefined,
        contentFileId,
        bucketId,
        folderUuid: createdFolderUuid,
      };
    } finally {
      await cleanupTempFile(tempPath);
    }
  },
};
