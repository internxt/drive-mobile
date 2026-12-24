import * as RNFS from '@dr.pogodin/react-native-fs';
import { EncryptionVersion } from '@internxt/sdk/dist/drive/storage/types';
import AppError from '@internxt/sdk/dist/shared/types/errors';
import * as MediaLibrary from 'expo-media-library/legacy';
import { AbortError } from 'src/network/errors';
import { HTTP_QUOTA_EXCEEDED } from 'src/services/common/httpStatusCodes';
import { uploadFile } from 'src/network/upload';
import asyncStorageService from 'src/services/AsyncStorageService';
import { isThumbnailSupported } from 'src/services/common/media/thumbnail.constants';
import { generateThumbnail } from 'src/services/common/media/thumbnail.generation';
import { uploadService } from 'src/services/common/network/upload/upload.service';
import { photoBackupFolders } from './PhotoBackupFolders';
import { AssetOnlyInICloudError, DeviceStorageFullError } from './errors';
import { downloadOriginal, exportLivePhotoComponents } from './LivePhotoNativeModule';
import { PhotoUploadService, uploadCurrentPairedVideo } from './PhotoUploadService';

jest.mock('expo-media-library/legacy', () => ({
  getAssetInfoAsync: jest.fn(),
  MediaType: { photo: 'photo', video: 'video', audio: 'audio', unknown: 'unknown' },
}));

jest.mock('@dr.pogodin/react-native-fs', () => ({
  stat: jest.fn(),
  unlink: jest.fn(),
  copyFile: jest.fn(),
  CachesDirectoryPath: '/cache',
}));

jest.mock('src/network/upload', () => ({
  uploadFile: jest.fn(),
}));

jest.mock('src/services/AsyncStorageService', () => ({
  __esModule: true,
  default: { getUser: jest.fn() },
}));

jest.mock('src/lib/network', () => ({
  getEnvironmentConfigFromUser: jest.fn().mockReturnValue({
    bucketId: 'bucket-id',
    encryptionKey: 'mnemonic',
    bridgeUser: 'bridge-user',
    bridgePass: 'bridge-pass',
  }),
}));

jest.mock('src/services/AppService', () => ({
  constants: { BRIDGE_URL: 'https://bridge.example.com' },
}));

jest.mock('src/services/common/media/thumbnail.constants', () => ({
  isThumbnailSupported: jest.fn(),
}));

jest.mock('src/services/common/media/thumbnail.generation', () => ({
  generateThumbnail: jest.fn(),
}));

jest.mock('src/services/common/network/upload/upload.service', () => ({
  uploadService: {
    checkFileExistence: jest.fn(),
    createFileEntry: jest.fn(),
    replaceFileEntry: jest.fn(),
    createThumbnailEntry: jest.fn(),
  },
}));

jest.mock('./PhotoBackupFolders', () => ({
  photoBackupFolders: {
    getOrCreateFolderForDate: jest.fn(),
  },
}));

jest.mock('./LivePhotoNativeModule', () => ({
  downloadOriginal: jest.fn().mockResolvedValue(undefined),
  exportLivePhotoComponents: jest.fn(),
}));

jest.mock('./database/photosLocalDB', () => ({
  photosLocalDB: {
    getStatus: jest.fn().mockResolvedValue(null),
  },
}));

const mockGetAssetInfoAsync = MediaLibrary.getAssetInfoAsync as jest.Mock;
const mockRnfsStat = RNFS.stat as jest.Mock;
const mockRnfsUnlink = RNFS.unlink as jest.Mock;
const mockUploadFile = uploadFile as jest.Mock;
const mockGetUser = asyncStorageService.getUser as jest.Mock;
const mockGenerateThumbnail = generateThumbnail as jest.Mock;
const mockIsThumbnailSupported = jest.mocked(isThumbnailSupported);
const mockCheckFileExistence = uploadService.checkFileExistence as jest.Mock;
const mockCreateFileEntry = uploadService.createFileEntry as jest.Mock;
const mockReplaceFileEntry = uploadService.replaceFileEntry as jest.Mock;
const mockCreateThumbnailEntry = uploadService.createThumbnailEntry as jest.Mock;
const mockGetOrCreateFolder = photoBackupFolders.getOrCreateFolderForDate as jest.Mock;
const mockDownloadOriginal = downloadOriginal as jest.Mock;
const mockExportLivePhotoComponents = exportLivePhotoComponents as jest.Mock;

const DEVICE_ID = 'device-123';
const PHOTOS_BUCKET = 'photos-bucket-456';
const LOCAL_PATH = '/var/mobile/Media/DCIM/photo.jpg';
const LOCAL_URI = `file://${LOCAL_PATH}`;

const makeAsset = (overrides?: Partial<MediaLibrary.Asset>): MediaLibrary.Asset =>
  ({
    id: 'asset-1',
    filename: 'photo.jpg',
    uri: LOCAL_URI,
    mediaType: MediaLibrary.MediaType.photo,
    creationTime: new Date('2024-06-15T10:00:00Z').getTime(),
    modificationTime: new Date('2024-06-15T12:00:00Z').getTime(),
    duration: 0,
    width: 1920,
    height: 1080,
    ...overrides,
  }) as MediaLibrary.Asset;

beforeEach(() => {
  jest.clearAllMocks();

  mockGetAssetInfoAsync.mockResolvedValue({ localUri: LOCAL_URI });
  mockRnfsStat.mockResolvedValue({ size: 2_000_000 });
  mockRnfsUnlink.mockResolvedValue(undefined);
  mockGetUser.mockResolvedValue({ bucket: 'bucket-id', mnemonic: 'mnemonic' });
  mockGetOrCreateFolder.mockResolvedValue('folder-uuid');

  mockUploadFile.mockResolvedValueOnce('bucket-file-id').mockResolvedValueOnce('thumb-bucket-file-id');

  mockCheckFileExistence.mockResolvedValue({ existentFiles: [] });
  mockCreateFileEntry.mockResolvedValue({ uuid: 'drive-file-uuid', createdAt: '2024-06-15T12:30:00.000Z' });
  mockReplaceFileEntry.mockResolvedValue(undefined);

  mockIsThumbnailSupported.mockReturnValue(true);
  mockGenerateThumbnail.mockResolvedValue({
    path: '/tmp/thumb.jpg',
    width: 512,
    height: 288,
    size: 40_000,
    type: 'JPEG',
  });
  mockCreateThumbnailEntry.mockResolvedValue({});
});

describe('PhotoUploadService.upload', () => {
  test('when uploading a supported image, then a thumbnail is generated and registered with the drive file uuid', async () => {
    const asset = makeAsset();

    await PhotoUploadService.upload(asset, DEVICE_ID, PHOTOS_BUCKET);

    expect(mockGenerateThumbnail).toHaveBeenCalledWith(LOCAL_URI, 'jpg');
    expect(mockCreateThumbnailEntry).toHaveBeenCalledWith({
      fileUuid: 'drive-file-uuid',
      type: 'JPEG',
      size: 40_000,
      maxWidth: 512,
      maxHeight: 288,
      bucketId: PHOTOS_BUCKET,
      bucketFile: 'thumb-bucket-file-id',
      encryptVersion: EncryptionVersion.Aes03,
    });
  });

  test('when uploading a supported image, then the drive file uuid is returned', async () => {
    const result = await PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET);
    expect(result.photoUuid).toBe('drive-file-uuid');
  });

  test('when uploading a supported image, then the thumbnail ref and content fileId/bucket already computed are returned so the caller can skip a Drive fetch', async () => {
    const result = await PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET);

    expect(result.thumbnail).toEqual({
      bucketId: PHOTOS_BUCKET,
      bucketFile: 'thumb-bucket-file-id',
      type: 'JPEG',
      localPath: undefined,
    });
    expect(result.contentFileId).toBe('bucket-file-id');
    expect(result.bucketId).toBe(PHOTOS_BUCKET);
  });

  test('when the photo already exists in Drive, then its existing uuid is returned without uploading again', async () => {
    mockCheckFileExistence.mockResolvedValue({ existentFiles: [{ uuid: 'existing-uuid' }] });

    const result = await PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET);

    expect(result.photoUuid).toBe('existing-uuid');
    expect(mockUploadFile).not.toHaveBeenCalled();
    expect(mockCreateFileEntry).not.toHaveBeenCalled();
  });

  test('when the photo already exists in Drive, then no thumbnail/content refs are returned — the caller falls back to a fetch-based backfill', async () => {
    mockCheckFileExistence.mockResolvedValue({ existentFiles: [{ uuid: 'existing-uuid' }] });

    const result = await PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET);

    expect(result.thumbnail).toBeUndefined();
    expect(result.contentFileId).toBeUndefined();
  });

  test('when the network layer throws an abort error, then the abort error propagates with its name intact and is not wrapped', async () => {
    mockUploadFile.mockReset().mockRejectedValueOnce(new AbortError());

    await expect(PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET)).rejects.toMatchObject({
      name: AbortError.errorName,
    });
  });

  test('when the network layer throws a generic error, then it is wrapped with bucket upload context', async () => {
    mockUploadFile.mockReset().mockRejectedValueOnce(new Error('network timeout'));

    await expect(PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET)).rejects.toThrow(
      'Bucket upload failed',
    );
    expect(mockCreateFileEntry).not.toHaveBeenCalled();
  });

  test('when the bucket rejects the upload because the storage is full, then the error keeps that status so the backup can pause', async () => {
    mockUploadFile.mockReset().mockRejectedValueOnce(new AppError('Max space used', HTTP_QUOTA_EXCEEDED));

    await expect(PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET)).rejects.toMatchObject({
      message: expect.stringContaining('Bucket upload failed'),
      status: HTTP_QUOTA_EXCEEDED,
    });
  });

  test('when the asset extension is not supported for thumbnails, then no thumbnail is created and the upload still succeeds', async () => {
    mockIsThumbnailSupported.mockReturnValue(false);
    mockUploadFile.mockReset().mockResolvedValueOnce('bucket-file-id');

    const result = await PhotoUploadService.upload(makeAsset({ filename: 'photo.dng' }), DEVICE_ID, PHOTOS_BUCKET);

    expect(mockGenerateThumbnail).not.toHaveBeenCalled();
    expect(mockCreateThumbnailEntry).not.toHaveBeenCalled();
    expect(result.photoUuid).toBe('drive-file-uuid');
  });

  test('when thumbnail generation throws, then the upload still returns the drive file uuid', async () => {
    mockGenerateThumbnail.mockRejectedValue(new Error('OOM'));
    // Only one uploadFile call for the main file
    mockUploadFile.mockReset().mockResolvedValueOnce('bucket-file-id');

    const result = await PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET);

    expect(result.photoUuid).toBe('drive-file-uuid');
    expect(mockCreateThumbnailEntry).not.toHaveBeenCalled();
  });

  test('when the thumbnail bucket upload throws, then the main upload still returns the drive file uuid', async () => {
    mockUploadFile
      .mockReset()
      .mockResolvedValueOnce('bucket-file-id')
      .mockRejectedValueOnce(new Error('network error'));

    const result = await PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET);

    expect(result.photoUuid).toBe('drive-file-uuid');
    expect(mockCreateThumbnailEntry).not.toHaveBeenCalled();
  });

  test('when the thumbnail bucket upload throws, then the thumbnail temp file is still cleaned up', async () => {
    mockUploadFile
      .mockReset()
      .mockResolvedValueOnce('bucket-file-id')
      .mockRejectedValueOnce(new Error('network error'));

    await PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET);

    expect(mockRnfsUnlink).toHaveBeenCalledWith('/tmp/thumb.jpg');
  });

  test('when createFileEntry returns a 409 conflict, then the existing uuid is recovered via checkFileExistence', async () => {
    mockCheckFileExistence
      .mockResolvedValueOnce({ existentFiles: [] })
      .mockResolvedValueOnce({ existentFiles: [{ uuid: 'recovered-uuid' }] });
    mockCreateFileEntry.mockRejectedValueOnce({ status: 409 });
    mockUploadFile.mockReset().mockResolvedValueOnce('bucket-file-id');

    const result = await PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET);

    expect(result.photoUuid).toBe('recovered-uuid');
  });

  test('when a photo with its name appears in Drive while the photo is being uploaded, then the uploaded content is not recorded as its content', async () => {
    mockCheckFileExistence
      .mockResolvedValueOnce({ existentFiles: [] })
      .mockResolvedValueOnce({ existentFiles: [{ uuid: 'recovered-uuid' }] });
    mockCreateFileEntry.mockRejectedValueOnce({ status: 409 });
    mockUploadFile.mockReset().mockResolvedValueOnce('bucket-file-id');

    const result = await PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET);

    expect(result.contentFileId).toBeUndefined();
  });

  test('when createFileEntry returns a 409 conflict and checkFileExistence finds nothing, then the original error is rethrown', async () => {
    mockCheckFileExistence.mockResolvedValueOnce({ existentFiles: [] }).mockResolvedValueOnce({ existentFiles: [] });
    mockCreateFileEntry.mockRejectedValueOnce({ status: 409 });
    mockUploadFile.mockReset().mockResolvedValueOnce('bucket-file-id');

    await expect(PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET)).rejects.toMatchObject({
      status: 409,
    });
  });

  test('when the asset has no local URI, then the upload still proceeds using the asset URI as fallback', async () => {
    mockGetAssetInfoAsync.mockResolvedValue({ localUri: null });

    await PhotoUploadService.upload(makeAsset(), DEVICE_ID, PHOTOS_BUCKET);

    expect(mockUploadFile).toHaveBeenCalledWith(
      LOCAL_PATH,
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });
});

describe('PhotoUploadService.replace', () => {
  test('when replacing an asset, then a thumbnail is regenerated and registered against the existing file uuid', async () => {
    const asset = makeAsset();

    await PhotoUploadService.replace(asset, 'existing-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(mockGenerateThumbnail).toHaveBeenCalledWith(LOCAL_URI, 'jpg');
    expect(mockCreateThumbnailEntry).toHaveBeenCalledWith(expect.objectContaining({ fileUuid: 'existing-remote-id' }));
  });

  test('when replacing an asset, then the existing remote file id is returned', async () => {
    const result = await PhotoUploadService.replace(makeAsset(), 'existing-remote-id', DEVICE_ID, PHOTOS_BUCKET);
    expect(result.photoUuid).toBe('existing-remote-id');
  });

  test('when replacing an asset, then the new thumbnail ref and content fileId/bucket are returned so the caller can write a complete cloud_asset row without a fetch', async () => {
    const result = await PhotoUploadService.replace(makeAsset(), 'existing-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(result.thumbnail).toEqual({
      bucketId: PHOTOS_BUCKET,
      bucketFile: 'thumb-bucket-file-id',
      type: 'JPEG',
      localPath: undefined,
    });
    expect(result.contentFileId).toBe('bucket-file-id');
    expect(result.bucketId).toBe(PHOTOS_BUCKET);
  });

  test('when the bucket rejects a replace because the storage is full, then the error keeps that status so the backup can pause', async () => {
    mockUploadFile.mockReset().mockRejectedValueOnce(new AppError('Max space used', HTTP_QUOTA_EXCEEDED));

    await expect(
      PhotoUploadService.replace(makeAsset(), 'existing-remote-id', DEVICE_ID, PHOTOS_BUCKET),
    ).rejects.toMatchObject({ status: HTTP_QUOTA_EXCEEDED });
  });

  test('when thumbnail generation fails during a replace, then the replace still returns the existing remote file id', async () => {
    mockGenerateThumbnail.mockRejectedValue(new Error('codec error'));
    mockUploadFile.mockReset().mockResolvedValueOnce('bucket-file-id');

    const result = await PhotoUploadService.replace(makeAsset(), 'existing-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(result.photoUuid).toBe('existing-remote-id');
  });

  test('when the server rejects the replace with a 400, then a new drive entry is created and its uuid is returned', async () => {
    mockReplaceFileEntry.mockRejectedValue(new AppError('file can not be replaced', 400));
    mockCreateFileEntry.mockResolvedValue({ uuid: 'new-drive-uuid' });

    const result = await PhotoUploadService.replace(makeAsset(), 'deleted-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(mockCreateFileEntry).toHaveBeenCalledTimes(1);
    expect(result.photoUuid).toBe('new-drive-uuid');
  });

  test('when the replaced photo is gone from Drive and a photo with its name is already there, then that photo gets the new content', async () => {
    mockReplaceFileEntry
      .mockRejectedValueOnce(new AppError('file can not be replaced', 400))
      .mockResolvedValueOnce(undefined);
    mockCreateFileEntry.mockRejectedValueOnce({ status: 409 });
    mockCheckFileExistence.mockResolvedValueOnce({ existentFiles: [{ uuid: 'same-name-uuid' }] });
    mockUploadFile.mockReset().mockResolvedValueOnce('bucket-file-id');

    const result = await PhotoUploadService.replace(makeAsset(), 'deleted-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(mockReplaceFileEntry).toHaveBeenLastCalledWith(
      'same-name-uuid',
      expect.objectContaining({ fileId: 'bucket-file-id' }),
    );
    expect(result.photoUuid).toBe('same-name-uuid');
  });

  test('when the server rejects the replace with a 400 and a new entry is created, then the thumbnail is registered against the new file uuid', async () => {
    mockReplaceFileEntry.mockRejectedValue(new AppError('file can not be replaced', 400));
    mockCreateFileEntry.mockResolvedValue({ uuid: 'new-drive-uuid' });

    await PhotoUploadService.replace(makeAsset(), 'deleted-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(mockCreateThumbnailEntry).toHaveBeenCalledWith(expect.objectContaining({ fileUuid: 'new-drive-uuid' }));
  });

  test('when an existing entry is replaced in place, then no day folder is reported so the stored one is kept', async () => {
    const result = await PhotoUploadService.replace(makeAsset(), 'existing-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(result.folderUuid).toBeUndefined();
  });

  test('when the server rejects the replace with a 400 and a new entry is created, then the day folder it was created in is reported', async () => {
    mockReplaceFileEntry.mockRejectedValue(new AppError('file can not be replaced', 400));
    mockCreateFileEntry.mockResolvedValue({ uuid: 'new-drive-uuid' });

    const result = await PhotoUploadService.replace(makeAsset(), 'deleted-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(result.folderUuid).toBe('folder-uuid');
  });

  test('when the server rejects the replace with a non-400 error, then the error is propagated without creating a new entry', async () => {
    mockReplaceFileEntry.mockRejectedValue(new AppError('internal server error', 500));

    await expect(PhotoUploadService.replace(makeAsset(), 'remote-id', DEVICE_ID, PHOTOS_BUCKET)).rejects.toThrow();
    expect(mockCreateFileEntry).not.toHaveBeenCalled();
  });

  test('when the asset has no local URI, then the replace still proceeds using the asset URI as fallback', async () => {
    mockGetAssetInfoAsync.mockResolvedValue({ localUri: null });

    await PhotoUploadService.replace(makeAsset(), 'existing-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(mockUploadFile).toHaveBeenCalledWith(
      LOCAL_PATH,
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  test('when replacing an asset, then the destination folder is resolved for the asset creation date', async () => {
    const asset = makeAsset({ creationTime: new Date('2024-03-10T08:00:00Z').getTime() });

    await PhotoUploadService.replace(asset, 'existing-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(mockGetOrCreateFolder).toHaveBeenCalledWith(DEVICE_ID, new Date('2024-03-10T08:00:00Z'));
  });

  test('when replacing an asset, then it does not check Drive for a duplicate file first', async () => {
    mockUploadFile.mockReset().mockResolvedValueOnce('bucket-file-id').mockResolvedValueOnce('thumb-bucket-file-id');

    await PhotoUploadService.replace(makeAsset(), 'existing-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(mockCheckFileExistence).not.toHaveBeenCalled();
  });

  test('when checkFileExistence would report the target file as a duplicate, then the replace still succeeds', async () => {
    mockUploadFile.mockReset().mockResolvedValueOnce('bucket-file-id').mockResolvedValueOnce('thumb-bucket-file-id');
    mockCheckFileExistence.mockResolvedValue({ existentFiles: [{ uuid: 'existing-remote-id' }] });

    const result = await PhotoUploadService.replace(makeAsset(), 'existing-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(result.photoUuid).toBe('existing-remote-id');
    expect(mockReplaceFileEntry).toHaveBeenCalledWith(
      'existing-remote-id',
      expect.objectContaining({ fileId: 'bucket-file-id' }),
    );
  });
});

describe('PhotoUploadService.upload of a Live Photo', () => {
  const makeLivePhotoAsset = () =>
    makeAsset({ filename: 'IMG_0001.HEIC', mediaSubtypes: ['livePhoto'] } as Partial<MediaLibrary.Asset>);

  beforeEach(() => {
    mockExportLivePhotoComponents.mockResolvedValue({
      photo: { uri: 'file:///tmp/photo.heic', size: 2_000_000, fileName: 'IMG_0001.HEIC' },
      video: { uri: 'file:///tmp/video.mov', size: 3_000_000, fileName: 'IMG_0001.MOV' },
    });
  });

  test('when a Live Photo is uploaded for the first time, then the content file id of its photo is returned so the caller can skip a Drive fetch', async () => {
    const result = await PhotoUploadService.upload(makeLivePhotoAsset(), DEVICE_ID, PHOTOS_BUCKET);

    expect(result.contentFileId).toBe('bucket-file-id');
    expect(result.bucketId).toBe(PHOTOS_BUCKET);
  });

  test('when the photo of a Live Photo already exists in Drive, then no content file id is returned', async () => {
    mockCheckFileExistence.mockResolvedValue({ existentFiles: [{ uuid: 'existing-uuid' }] });

    const result = await PhotoUploadService.upload(makeLivePhotoAsset(), DEVICE_ID, PHOTOS_BUCKET);

    expect(result.photoUuid).toBe('existing-uuid');
    expect(result.contentFileId).toBeUndefined();
  });

  test('when the bucket rejects the photo of a Live Photo because the storage is full, then the error keeps that status so the backup can pause', async () => {
    mockUploadFile.mockReset().mockRejectedValueOnce(new AppError('Max space used', HTTP_QUOTA_EXCEEDED));

    await expect(PhotoUploadService.upload(makeLivePhotoAsset(), DEVICE_ID, PHOTOS_BUCKET)).rejects.toMatchObject({
      status: HTTP_QUOTA_EXCEEDED,
    });
  });
});

describe('PhotoUploadService.replace of a Live Photo', () => {
  const makeLivePhotoAsset = () =>
    makeAsset({ filename: 'IMG_0001.HEIC', mediaSubtypes: ['livePhoto'] } as Partial<MediaLibrary.Asset>);

  beforeEach(() => {
    mockExportLivePhotoComponents.mockResolvedValue({
      photo: { uri: 'file:///tmp/photo.heic', size: 2_000_000, fileName: 'FullSizeRender.heic' },
      video: { uri: 'file:///tmp/video.mov', size: 3_000_000, fileName: 'FullSizeRender.mov' },
    });
    mockUploadFile
      .mockReset()
      .mockResolvedValueOnce('photo-bucket-file-id')
      .mockResolvedValueOnce('thumb-bucket-file-id')
      .mockResolvedValueOnce('video-bucket-file-id');
  });

  test('when an edited Live Photo that already has its video in Drive is replaced, then the content of both files is swapped in place', async () => {
    const result = await PhotoUploadService.replace(makeLivePhotoAsset(), 'photo-remote-id', DEVICE_ID, PHOTOS_BUCKET, {
      existingPairedVideoRemoteFileId: 'video-remote-id',
    });

    expect(mockReplaceFileEntry).toHaveBeenCalledWith('photo-remote-id', {
      fileId: 'photo-bucket-file-id',
      size: 2_000_000,
    });
    expect(mockReplaceFileEntry).toHaveBeenCalledWith('video-remote-id', {
      fileId: 'video-bucket-file-id',
      size: 2_000_000,
    });
    expect(mockCheckFileExistence).not.toHaveBeenCalled();
    expect(result.photoUuid).toBe('photo-remote-id');
    expect(result.pairedVideoUuid).toBe('video-remote-id');
  });

  test('when the video of an edited Live Photo is replaced, then only the photo gets a new thumbnail', async () => {
    await PhotoUploadService.replace(makeLivePhotoAsset(), 'photo-remote-id', DEVICE_ID, PHOTOS_BUCKET, {
      existingPairedVideoRemoteFileId: 'video-remote-id',
    });

    expect(mockCreateThumbnailEntry).toHaveBeenCalledTimes(1);
    expect(mockCreateThumbnailEntry).toHaveBeenCalledWith(expect.objectContaining({ fileUuid: 'photo-remote-id' }));
  });

  test('when an edited Live Photo without a video in Drive is replaced, then its video is uploaded as a new file', async () => {
    mockCreateFileEntry.mockResolvedValue({ uuid: 'new-video-uuid' });

    const result = await PhotoUploadService.replace(makeLivePhotoAsset(), 'photo-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(mockReplaceFileEntry).toHaveBeenCalledTimes(1);
    expect(mockCreateFileEntry).toHaveBeenCalledWith(expect.objectContaining({ fileId: 'video-bucket-file-id' }));
    expect(result.pairedVideoUuid).toBe('new-video-uuid');
  });

  test('when replacing the video of an edited Live Photo fails, then the photo is still replaced and no video is returned', async () => {
    mockReplaceFileEntry
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new AppError('internal server error', 500));

    const result = await PhotoUploadService.replace(makeLivePhotoAsset(), 'photo-remote-id', DEVICE_ID, PHOTOS_BUCKET, {
      existingPairedVideoRemoteFileId: 'video-remote-id',
    });

    expect(result.photoUuid).toBe('photo-remote-id');
    expect(result.pairedVideoUuid).toBeUndefined();
  });

  test('when the video of an edited Live Photo was trashed in Drive, then a new video entry is created and returned', async () => {
    mockReplaceFileEntry
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new AppError('file can not be replaced', 400));
    mockCreateFileEntry.mockResolvedValue({ uuid: 'new-video-uuid' });

    const result = await PhotoUploadService.replace(makeLivePhotoAsset(), 'photo-remote-id', DEVICE_ID, PHOTOS_BUCKET, {
      existingPairedVideoRemoteFileId: 'trashed-video-id',
    });

    expect(mockCreateFileEntry).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 'video-bucket-file-id', type: 'mov' }),
    );
    expect(result.pairedVideoUuid).toBe('new-video-uuid');
  });

  test('when an edited Live Photo without a video id is replaced and a video with its name is already in Drive, then that video gets the new content instead of being reused', async () => {
    mockCheckFileExistence.mockResolvedValue({ existentFiles: [{ uuid: 'same-name-video-uuid' }] });

    const result = await PhotoUploadService.replace(makeLivePhotoAsset(), 'photo-remote-id', DEVICE_ID, PHOTOS_BUCKET);

    expect(mockReplaceFileEntry).toHaveBeenCalledWith(
      'same-name-video-uuid',
      expect.objectContaining({
        fileId: 'video-bucket-file-id',
      }),
    );
    expect(result.pairedVideoUuid).toBe('same-name-video-uuid');
  });
});

describe('uploading the current video of a Live Photo', () => {
  const credentials = { bucketId: PHOTOS_BUCKET, encryptionKey: 'key', bridgeUser: 'user', bridgePass: 'pass' };
  const videoParams = {
    videoLocalPath: '/tmp/video.mov',
    videoFileName: 'FullSizeRender.mov',
    photoPlainName: 'IMG_0001',
    folderUuid: 'folder-uuid',
    creationIso: '2026-01-01T00:00:00.000Z',
    modificationIso: '2026-01-02T00:00:00.000Z',
    credentials,
  };

  beforeEach(() => {
    mockUploadFile.mockReset().mockResolvedValue('video-bucket-file-id');
  });

  test('when the Live Photo already has a video in Drive, then the content of that video is replaced', async () => {
    const videoUuid = await uploadCurrentPairedVideo({ ...videoParams, existingPairedVideoRemoteFileId: 'video-uuid' });

    expect(mockReplaceFileEntry).toHaveBeenCalledWith(
      'video-uuid',
      expect.objectContaining({
        fileId: 'video-bucket-file-id',
      }),
    );
    expect(mockCheckFileExistence).not.toHaveBeenCalled();
    expect(videoUuid).toBe('video-uuid');
  });

  test('when the Live Photo has no video in Drive and none has its name, then the video is uploaded as a new file', async () => {
    mockCreateFileEntry.mockResolvedValue({ uuid: 'new-video-uuid' });

    const videoUuid = await uploadCurrentPairedVideo(videoParams);

    expect(mockCreateFileEntry).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 'video-bucket-file-id', plainName: 'IMG_0001.livephoto', type: 'mov' }),
    );
    expect(mockReplaceFileEntry).not.toHaveBeenCalled();
    expect(videoUuid).toBe('new-video-uuid');
  });

  test('when the Live Photo has no video id but a video with its name is in Drive, then that video gets the current content', async () => {
    mockCheckFileExistence.mockResolvedValue({ existentFiles: [{ uuid: 'same-name-video-uuid' }] });

    const videoUuid = await uploadCurrentPairedVideo(videoParams);

    expect(mockReplaceFileEntry).toHaveBeenCalledWith(
      'same-name-video-uuid',
      expect.objectContaining({
        fileId: 'video-bucket-file-id',
      }),
    );
    expect(videoUuid).toBe('same-name-video-uuid');
  });

  test('when a video with its name appears in Drive while the video is being uploaded, then that video gets the current content', async () => {
    mockCheckFileExistence
      .mockResolvedValueOnce({ existentFiles: [] })
      .mockResolvedValueOnce({ existentFiles: [{ uuid: 'same-name-video-uuid' }] });
    mockCreateFileEntry.mockRejectedValueOnce({ status: 409 });

    const videoUuid = await uploadCurrentPairedVideo(videoParams);

    expect(mockReplaceFileEntry).toHaveBeenCalledWith(
      'same-name-video-uuid',
      expect.objectContaining({
        fileId: 'video-bucket-file-id',
      }),
    );
    expect(videoUuid).toBe('same-name-video-uuid');
  });

  test('when the upload is cancelled, then the cancellation reaches the caller', async () => {
    mockUploadFile.mockReset().mockRejectedValue(new AbortError());

    await expect(
      uploadCurrentPairedVideo({ ...videoParams, existingPairedVideoRemoteFileId: 'video-uuid' }),
    ).rejects.toBeInstanceOf(AbortError);
  });
});

describe('backing up assets that are only in iCloud while downloading from iCloud is turned off', () => {
  const uploadWithoutDownloading = (asset: MediaLibrary.Asset) =>
    PhotoUploadService.upload(asset, DEVICE_ID, PHOTOS_BUCKET, { shouldDownloadFromICloud: false });
  const replaceWithoutDownloading = (asset: MediaLibrary.Asset) =>
    PhotoUploadService.replace(asset, 'existing-uuid', DEVICE_ID, PHOTOS_BUCKET, { shouldDownloadFromICloud: false });
  const makeICloudAsset = () => makeAsset({ uri: 'ph://asset-1' });
  const makeLivePhoto = () => makeAsset({ uri: 'ph://asset-1', mediaSubtypes: ['livePhoto'] });

  test.each([
    ['a new photo', uploadWithoutDownloading],
    ['an edited photo', replaceWithoutDownloading],
  ])('when %s is only in iCloud, then it is reported as such and nothing is uploaded', async (_, backUp) => {
    mockGetAssetInfoAsync.mockResolvedValue({ localUri: undefined, isNetworkAsset: true });

    await expect(backUp(makeICloudAsset())).rejects.toBeInstanceOf(AssetOnlyInICloudError);

    expect(mockGetAssetInfoAsync).toHaveBeenCalledWith('asset-1', { shouldDownloadFromNetwork: false });
    expect(mockUploadFile).not.toHaveBeenCalled();
  });

  test.each([
    ['a new Live Photo', uploadWithoutDownloading],
    ['an edited Live Photo', replaceWithoutDownloading],
  ])('when part of %s is only in iCloud, then it is not uploaded as a still photo', async (_, backUp) => {
    mockExportLivePhotoComponents.mockRejectedValueOnce(
      Object.assign(new Error('network access required'), { code: 'NETWORK_ACCESS_REQUIRED' }),
    );

    await expect(backUp(makeLivePhoto())).rejects.toBeInstanceOf(AssetOnlyInICloudError);

    expect(mockUploadFile).not.toHaveBeenCalled();
  });

  test('when the photo is on the device, then it is uploaded', async () => {
    const uploadedPhoto = await uploadWithoutDownloading(makeAsset());

    expect(uploadedPhoto.photoUuid).toBe('drive-file-uuid');
  });

  test('when iOS gives a local file of a photo whose original is in iCloud, then that file is uploaded', async () => {
    mockGetAssetInfoAsync.mockResolvedValue({ localUri: 'file:///var/mobile/photo.jpg', isNetworkAsset: true });

    const uploadedPhoto = await uploadWithoutDownloading(makeICloudAsset());

    expect(uploadedPhoto.photoUuid).toBe('drive-file-uuid');
  });

  test('when the original cannot be read for another reason, then it is not reported as being only in iCloud', async () => {
    mockGetAssetInfoAsync.mockResolvedValue({ localUri: undefined, isNetworkAsset: false });

    await expect(uploadWithoutDownloading(makeICloudAsset())).rejects.not.toBeInstanceOf(AssetOnlyInICloudError);
  });
});

describe('backing up assets that are only in iCloud when the device is full', () => {
  const backUpNew = (asset: MediaLibrary.Asset) => PhotoUploadService.upload(asset, DEVICE_ID, PHOTOS_BUCKET);
  const backUpEdited = (asset: MediaLibrary.Asset) =>
    PhotoUploadService.replace(asset, 'existing-uuid', DEVICE_ID, PHOTOS_BUCKET);
  const makeNativeError = (code: string) => Object.assign(new Error('native error'), { code });

  test.each([
    ['a new photo', backUpNew],
    ['an edited photo', backUpEdited],
  ])('when %s does not fit in the device, then it is reported as such and nothing is uploaded', async (_, backUp) => {
    mockGetAssetInfoAsync.mockResolvedValue({ localUri: undefined });
    mockDownloadOriginal.mockRejectedValueOnce(makeNativeError('NOT_ENOUGH_SPACE'));

    await expect(backUp(makeAsset({ uri: 'ph://asset-1' }))).rejects.toBeInstanceOf(DeviceStorageFullError);

    expect(mockUploadFile).not.toHaveBeenCalled();
  });

  test.each([
    ['a new Live Photo', backUpNew],
    ['an edited Live Photo', backUpEdited],
  ])('when part of %s does not fit in the device, then it is not uploaded as a still photo', async (_, backUp) => {
    mockExportLivePhotoComponents.mockRejectedValueOnce(makeNativeError('NOT_ENOUGH_SPACE'));

    await expect(backUp(makeAsset({ uri: 'ph://asset-1', mediaSubtypes: ['livePhoto'] }))).rejects.toBeInstanceOf(
      DeviceStorageFullError,
    );

    expect(mockUploadFile).not.toHaveBeenCalled();
  });

  test('when the download fails for another reason, then it is not reported as lack of space', async () => {
    mockGetAssetInfoAsync.mockResolvedValue({ localUri: undefined });
    mockDownloadOriginal.mockRejectedValueOnce(makeNativeError('DOWNLOAD_FAILED'));

    await expect(backUpNew(makeAsset({ uri: 'ph://asset-1' }))).rejects.toThrow('native error');
  });

  test('when the photo can be downloaded at the second attempt, then it is uploaded', async () => {
    mockGetAssetInfoAsync
      .mockResolvedValueOnce({ localUri: undefined })
      .mockResolvedValueOnce({ localUri: 'file:///var/mobile/photo.jpg' });

    const uploadedPhoto = await backUpNew(makeAsset({ uri: 'ph://asset-1' }));

    expect(uploadedPhoto.photoUuid).toBe('drive-file-uuid');
  });

  test('when the photo is on the device, then its download is not requested', async () => {
    await backUpNew(makeAsset());

    expect(mockDownloadOriginal).not.toHaveBeenCalled();
  });
});
