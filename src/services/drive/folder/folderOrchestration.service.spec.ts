import { FolderTree, FolderTreeNode } from '../../../types/drive/folderUpload';
import { MAX_SIZE_FOR_SINGLE_UPLOAD } from '../../../network/uploadLimits';
import {
  FOLDER_MULTIPART_UPLOAD_CONCURRENCY,
  FOLDER_UPLOAD_CONCURRENCY,
  getMaxDepth,
  uploadFolderContents,
} from './folderOrchestration.service';

const mockCreateFolder = jest.fn();
const mockCheckDuplicatedFolders = jest.fn();

jest.mock('./driveFolder.service', () => ({
  driveFolderService: {
    createFolder: (...args: unknown[]) => mockCreateFolder(...args),
    checkDuplicatedFolders: (...args: unknown[]) => mockCheckDuplicatedFolders(...args),
  },
}));

jest.mock('@internxt-mobile/services/common', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const ROOT = 'root-uuid';

const makeFile = (name: string, parentPath: string, size = 1024): FolderTreeNode => ({
  name,
  relativePath: parentPath ? `${parentPath}/${name}` : name,
  parentPath,
  isDirectory: false,
  size,
  uri: `file:///root/${parentPath ? parentPath + '/' : ''}${name}`,
});

const makeDir = (relativePath: string): FolderTreeNode => {
  const parts = relativePath.split('/');
  const name = parts.pop()!;
  const parentPath = parts.join('/');
  return { name, relativePath, parentPath, isDirectory: true, size: 0, uri: `file:///root/${relativePath}` };
};

const makeTree = (dirs: FolderTreeNode[], files: FolderTreeNode[]): FolderTree => ({ dirs, files });

const makeSignal = (aborted = false): AbortSignal => {
  const ctrl = new AbortController();
  if (aborted) ctrl.abort();
  return ctrl.signal;
};

describe('getMaxDepth', () => {
  test('when dirs is empty, then returns 0', () => {
    expect(getMaxDepth([])).toBe(0);
  });

  test('when dirs has a single flat entry, then returns 1', () => {
    expect(getMaxDepth([makeDir('photos')])).toBe(1);
  });

  test('when dirs has two entries one level deep, then returns 2', () => {
    expect(getMaxDepth([makeDir('photos'), makeDir('photos/vacation')])).toBe(2);
  });

  test('when dirs has three levels of nesting, then returns 3', () => {
    expect(getMaxDepth([makeDir('a'), makeDir('a/b'), makeDir('a/b/c')])).toBe(3);
  });
});

describe('uploadFolderContents', () => {
  const uploadFile = jest.fn();
  const onProgress = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockCreateFolder.mockResolvedValue({ uuid: 'new-folder-uuid' });
    mockCheckDuplicatedFolders.mockResolvedValue({ existentFolders: [] });
    uploadFile.mockResolvedValue(undefined);
  });

  describe('folder tree is mapped and uploaded correctly', () => {
    test('when tree is empty, then returns all-zero counts', async () => {
      const result = await uploadFolderContents({
        tree: makeTree([], []),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      expect(result).toEqual({
        totalFiles: 0,
        uploadedFiles: 0,
        failedFiles: 0,
        skippedFiles: 0,
        totalFolders: 0,
        createdFolders: 0,
        failedFolders: 0,
        cancelled: false,
      });
      expect(uploadFile).not.toHaveBeenCalled();
    });

    test('when tree has only root-level files, then uploads all files to rootParentUuid', async () => {
      const files = [makeFile('a.jpg', ''), makeFile('b.jpg', ''), makeFile('c.jpg', '')];

      const result = await uploadFolderContents({
        tree: makeTree([], files),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      expect(result).toEqual({
        totalFiles: 3,
        uploadedFiles: 3,
        failedFiles: 0,
        skippedFiles: 0,
        totalFolders: 0,
        createdFolders: 0,
        failedFolders: 0,
        cancelled: false,
      });
      expect(uploadFile).toHaveBeenCalledTimes(3);
      files.forEach((f) => {
        expect(uploadFile).toHaveBeenCalledWith(f, ROOT, expect.any(AbortSignal));
      });
    });

    test('when tree has one subfolder with one file, then creates the folder and uploads the file to it', async () => {
      // Arrange
      mockCreateFolder.mockResolvedValue({ uuid: 'photos-uuid' });
      const dirs = [makeDir('photos')];
      const files = [makeFile('img.jpg', 'photos')];

      // Act
      const result = await uploadFolderContents({
        tree: makeTree(dirs, files),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      // Assert
      expect(result.uploadedFiles).toBe(1);
      expect(mockCreateFolder).toHaveBeenCalledWith(ROOT, 'photos');
      expect(uploadFile).toHaveBeenCalledWith(files[0], 'photos-uuid', expect.any(AbortSignal));
    });

    test('when tree has two levels of nested dirs with files, then creates folders in order and routes files to correct parent UUIDs', async () => {
      // Arrange
      mockCreateFolder.mockResolvedValueOnce({ uuid: 'photos-uuid' }).mockResolvedValueOnce({ uuid: 'vacation-uuid' });
      const dirs = [makeDir('photos'), makeDir('photos/vacation')];
      const files = [makeFile('root.jpg', ''), makeFile('photo.jpg', 'photos'), makeFile('vac.jpg', 'photos/vacation')];

      // Act
      const result = await uploadFolderContents({
        tree: makeTree(dirs, files),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      // Assert
      expect(result).toEqual({
        totalFiles: 3,
        uploadedFiles: 3,
        failedFiles: 0,
        skippedFiles: 0,
        totalFolders: 2,
        createdFolders: 2,
        failedFolders: 0,
        cancelled: false,
      });
      expect(mockCreateFolder).toHaveBeenCalledWith(ROOT, 'photos');
      expect(mockCreateFolder).toHaveBeenCalledWith('photos-uuid', 'vacation');
      expect(uploadFile).toHaveBeenCalledWith(files[0], ROOT, expect.any(AbortSignal));
      expect(uploadFile).toHaveBeenCalledWith(files[1], 'photos-uuid', expect.any(AbortSignal));
      expect(uploadFile).toHaveBeenCalledWith(files[2], 'vacation-uuid', expect.any(AbortSignal));
    });

    test('when tree has nested dirs but no files, then creates all folders and does not upload any file', async () => {
      // Arrange
      mockCreateFolder.mockResolvedValueOnce({ uuid: 'a-uuid' }).mockResolvedValueOnce({ uuid: 'ab-uuid' });

      // Act
      const result = await uploadFolderContents({
        tree: makeTree([makeDir('a'), makeDir('a/b')], []),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      // Assert
      expect(result).toEqual({
        totalFiles: 0,
        uploadedFiles: 0,
        failedFiles: 0,
        skippedFiles: 0,
        totalFolders: 2,
        createdFolders: 2,
        failedFolders: 0,
        cancelled: false,
      });
      expect(mockCreateFolder).toHaveBeenCalledWith(ROOT, 'a');
      expect(mockCreateFolder).toHaveBeenCalledWith('a-uuid', 'b');
      expect(uploadFile).not.toHaveBeenCalled();
    });
  });

  describe('destination folder already exists on the server', () => {
    test('when createFolder returns 409, then calls checkDuplicatedFolders and uploads to the existing UUID', async () => {
      // Arrange
      mockCreateFolder.mockRejectedValueOnce({ status: 409, message: 'Already exists' });
      mockCheckDuplicatedFolders.mockResolvedValueOnce({
        existentFolders: [{ plainName: 'photos', uuid: 'existing-uuid' }],
      });

      // Act
      const result = await uploadFolderContents({
        tree: makeTree([makeDir('photos')], [makeFile('img.jpg', 'photos')]),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      // Assert
      expect(result.uploadedFiles).toBe(1);
      expect(uploadFile).toHaveBeenCalledWith(expect.anything(), 'existing-uuid', expect.any(AbortSignal));
    });

    test('when folder name has special characters and createFolder returns 409, then passes the name directly to checkDuplicatedFolders', async () => {
      // Arrange
      mockCreateFolder.mockRejectedValueOnce({ status: 409 });
      mockCheckDuplicatedFolders.mockResolvedValueOnce({
        existentFolders: [{ plainName: 'Café', uuid: 'cafe-uuid' }],
      });

      // Act
      await uploadFolderContents({
        tree: makeTree([makeDir('Café')], [makeFile('f.txt', 'Café')]),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      // Assert
      expect(mockCheckDuplicatedFolders).toHaveBeenCalledWith(ROOT, ['Café']);
      expect(uploadFile).toHaveBeenCalledWith(expect.anything(), 'cafe-uuid', expect.any(AbortSignal));
    });

    test('when createFolder returns 409 and checkDuplicatedFolders returns empty, then counts the dependent file as failed', async () => {
      // Arrange
      mockCreateFolder.mockRejectedValueOnce({ status: 409 });
      mockCheckDuplicatedFolders.mockResolvedValueOnce({ existentFolders: [] });

      // Act
      const result = await uploadFolderContents({
        tree: makeTree([makeDir('photos')], [makeFile('img.jpg', 'photos')]),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      // Assert
      expect(result.failedFiles).toBe(1);
      expect(result.uploadedFiles).toBe(0);
    });

    test('when createFolder returns a non-409 error, then does not call checkDuplicatedFolders', async () => {
      // Arrange
      mockCreateFolder.mockRejectedValueOnce({ status: 400, message: 'Bad Request' });

      // Act
      const result = await uploadFolderContents({
        tree: makeTree([makeDir('photos')], [makeFile('img.jpg', 'photos')]),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      // Assert
      expect(result.failedFiles).toBe(1);
      expect(mockCheckDuplicatedFolders).not.toHaveBeenCalled();
    });
  });

  describe('a file failure does not abort the rest of the upload', () => {
    test('when one file upload fails, then counts it as failed and continues uploading the rest', async () => {
      // Arrange
      uploadFile.mockRejectedValueOnce(new Error('Network error')).mockResolvedValue(undefined);
      const files = [makeFile('a.jpg', ''), makeFile('b.jpg', ''), makeFile('c.jpg', '')];

      // Act
      const result = await uploadFolderContents({
        tree: makeTree([], files),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      // Assert
      expect(result.failedFiles).toBe(1);
      expect(result.uploadedFiles).toBe(2);
      expect(result.cancelled).toBe(false);
    });

    test('when all file uploads fail, then counts all as failed and does not mark as cancelled', async () => {
      // Arrange
      uploadFile.mockRejectedValue(new Error('Network error'));
      const files = [makeFile('a.jpg', ''), makeFile('b.jpg', '')];

      // Act
      const result = await uploadFolderContents({
        tree: makeTree([], files),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      // Assert
      expect(result.failedFiles).toBe(2);
      expect(result.uploadedFiles).toBe(0);
      expect(result.cancelled).toBe(false);
    });
  });

  describe('a temporary server error while creating a folder is retried', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    const uploadWhileRunningTimers = async (tree: FolderTree) => {
      const pendingUpload = uploadFolderContents({
        tree,
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });
      await jest.runAllTimersAsync();
      return pendingUpload;
    };

    test('when creating a subfolder fails once with a server error, then it is created on the next attempt and its file is uploaded', async () => {
      // Arrange
      mockCreateFolder.mockRejectedValueOnce({ status: 502 }).mockResolvedValue({ uuid: 'photos-uuid' });

      // Act
      const result = await uploadWhileRunningTimers(makeTree([makeDir('photos')], [makeFile('img.jpg', 'photos')]));

      // Assert
      expect(mockCreateFolder).toHaveBeenCalledTimes(2);
      expect(result.failedFolders).toBe(0);
      expect(result.uploadedFiles).toBe(1);
      expect(uploadFile).toHaveBeenCalledWith(expect.anything(), 'photos-uuid', expect.any(AbortSignal));
    });

    test('when the server fails but had already created the subfolder, then the retry merges into it and its file is uploaded', async () => {
      // Arrange
      mockCreateFolder.mockRejectedValueOnce({ status: 502 }).mockRejectedValueOnce({ status: 409 });
      mockCheckDuplicatedFolders.mockResolvedValueOnce({ existentFolders: [{ uuid: 'existing-photos-uuid' }] });

      // Act
      const result = await uploadWhileRunningTimers(makeTree([makeDir('photos')], [makeFile('img.jpg', 'photos')]));

      // Assert
      expect(result.failedFolders).toBe(0);
      expect(result.uploadedFiles).toBe(1);
      expect(uploadFile).toHaveBeenCalledWith(expect.anything(), 'existing-photos-uuid', expect.any(AbortSignal));
    });
  });

  describe('progress is reported as files are processed', () => {
    test('when files succeed and fail, then calls onProgress once per file', async () => {
      uploadFile.mockRejectedValueOnce(new Error('fail')).mockResolvedValue(undefined);
      const files = [makeFile('a.jpg', ''), makeFile('b.jpg', ''), makeFile('c.jpg', '')];

      await uploadFolderContents({
        tree: makeTree([], files),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      expect(onProgress).toHaveBeenCalledTimes(3);
    });

    test('when all files succeed, then last onProgress call reports the total uploaded count', async () => {
      const files = [makeFile('a.jpg', ''), makeFile('b.jpg', '')];

      await uploadFolderContents({
        tree: makeTree([], files),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      expect(onProgress).toHaveBeenLastCalledWith(2, 0);
    });
  });

  describe('upload is stopped when a cancellation signal is received', () => {
    test('when signal is already aborted before calling, then returns cancelled=true without uploading any file', async () => {
      const result = await uploadFolderContents({
        tree: makeTree([], [makeFile('a.jpg', ''), makeFile('b.jpg', '')]),
        rootParentUuid: ROOT,
        signal: makeSignal(true),
        onProgress,
        uploadFile,
      });

      expect(result.cancelled).toBe(true);
      expect(result.failedFiles).toBe(0);
      expect(uploadFile).not.toHaveBeenCalled();
    });

    test('when uploadFile throws AbortError, then sets cancelled=true and does not increment failedFiles', async () => {
      // Arrange
      const abortError = new Error('Aborted');
      abortError.name = 'AbortError';
      uploadFile.mockRejectedValue(abortError);

      // Act
      const result = await uploadFolderContents({
        tree: makeTree([], [makeFile('a.jpg', ''), makeFile('b.jpg', '')]),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      // Assert
      expect(result.failedFiles).toBe(0);
      expect(result.cancelled).toBe(true);
    });

    test('when signal is aborted after first upload, then does not start more than the concurrent limit', async () => {
      // Arrange
      const abortController = new AbortController();
      let callCount = 0;

      uploadFile.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) abortController.abort();
      });

      const files = Array.from({ length: 10 }, (_, i) => makeFile(`f${i}.jpg`, ''));

      // Act
      const result = await uploadFolderContents({
        tree: makeTree([], files),
        rootParentUuid: ROOT,
        signal: abortController.signal,
        onProgress,
        uploadFile,
      });

      // Assert
      expect(result.cancelled).toBe(true);
      expect(uploadFile.mock.calls.length).toBeLessThanOrEqual(FOLDER_UPLOAD_CONCURRENCY);
    });

    test('when signal is pre-aborted and tree is empty, then returns all-zero counts with cancelled=true', async () => {
      const result = await uploadFolderContents({
        tree: makeTree([], []),
        rootParentUuid: ROOT,
        signal: makeSignal(true),
        onProgress,
        uploadFile,
      });

      expect(result).toEqual({
        totalFiles: 0,
        uploadedFiles: 0,
        failedFiles: 0,
        skippedFiles: 0,
        totalFolders: 0,
        createdFolders: 0,
        failedFolders: 0,
        cancelled: true,
      });
    });
  });

  describe('simultaneous uploads do not interfere with each other', () => {
    test('when two uploads run concurrently with independent signals, then both complete with their own file counts', async () => {
      // Arrange
      const onProgressA = jest.fn();
      const onProgressB = jest.fn();
      const uploadFileA = jest.fn().mockResolvedValue(undefined);
      const uploadFileB = jest.fn().mockResolvedValue(undefined);

      // Act
      const [resultA, resultB] = await Promise.all([
        uploadFolderContents({
          tree: makeTree([], [makeFile('a1.jpg', ''), makeFile('a2.jpg', '')]),
          rootParentUuid: 'root-a',
          signal: makeSignal(),
          onProgress: onProgressA,
          uploadFile: uploadFileA,
        }),
        uploadFolderContents({
          tree: makeTree([], [makeFile('b1.jpg', ''), makeFile('b2.jpg', ''), makeFile('b3.jpg', '')]),
          rootParentUuid: 'root-b',
          signal: makeSignal(),
          onProgress: onProgressB,
          uploadFile: uploadFileB,
        }),
      ]);

      // Assert
      expect(resultA).toEqual({
        totalFiles: 2,
        uploadedFiles: 2,
        failedFiles: 0,
        skippedFiles: 0,
        totalFolders: 0,
        createdFolders: 0,
        failedFolders: 0,
        cancelled: false,
      });
      expect(resultB).toEqual({
        totalFiles: 3,
        uploadedFiles: 3,
        failedFiles: 0,
        skippedFiles: 0,
        totalFolders: 0,
        createdFolders: 0,
        failedFolders: 0,
        cancelled: false,
      });
      expect(uploadFileA).toHaveBeenCalledTimes(2);
      expect(uploadFileB).toHaveBeenCalledTimes(3);
    });

    test('when signal A is aborted mid-upload, then upload B completes successfully', async () => {
      // Arrange
      const firstUploadController = new AbortController();
      const uploadFileA = jest.fn().mockImplementation(async () => {
        firstUploadController.abort();
      });
      const uploadFileB = jest.fn().mockResolvedValue(undefined);

      // Act
      const [resultA, resultB] = await Promise.all([
        uploadFolderContents({
          tree: makeTree([], [makeFile('a.jpg', ''), makeFile('a2.jpg', '')]),
          rootParentUuid: 'root-a',
          signal: firstUploadController.signal,
          onProgress: jest.fn(),
          uploadFile: uploadFileA,
        }),
        uploadFolderContents({
          tree: makeTree([], [makeFile('b1.jpg', ''), makeFile('b2.jpg', '')]),
          rootParentUuid: 'root-b',
          signal: makeSignal(),
          onProgress: jest.fn(),
          uploadFile: uploadFileB,
        }),
      ]);

      // Assert
      expect(resultA.cancelled).toBe(true);
      expect(resultB.cancelled).toBe(false);
      expect(resultB.uploadedFiles).toBe(2);
    });
  });

  describe('large files share fewer upload slots than small ones', () => {
    const LARGE_FILE_SIZE = MAX_SIZE_FOR_SINGLE_UPLOAD + 1;
    const LARGE_FILE_PREFIX = 'large';
    const SMALL_FILE_PREFIX = 'small';
    const LARGE_FILES_COUNT = FOLDER_UPLOAD_CONCURRENCY;
    const SMALL_FILES_COUNT = FOLDER_UPLOAD_CONCURRENCY * 2;

    const makeLargeFiles = (count: number) =>
      Array.from({ length: count }, (_, index) => makeFile(`${LARGE_FILE_PREFIX}${index}.bin`, '', LARGE_FILE_SIZE));
    const makeSmallFiles = (count: number) =>
      Array.from({ length: count }, (_, index) => makeFile(`${SMALL_FILE_PREFIX}${index}.bin`, ''));
    const isLargeFile = (file: FolderTreeNode) => file.name.startsWith(LARGE_FILE_PREFIX);
    const waitForPendingWork = () => new Promise((resolve) => setImmediate(resolve));

    test('when many large and small files upload, then large ones never exceed their limit and the total never exceeds the general limit', async () => {
      // Arrange
      let runningTotal = 0;
      let runningLarge = 0;
      let maxRunningTotal = 0;
      let maxRunningLarge = 0;
      uploadFile.mockImplementation(async (file: FolderTreeNode) => {
        runningTotal++;
        maxRunningTotal = Math.max(maxRunningTotal, runningTotal);
        if (isLargeFile(file)) {
          runningLarge++;
          maxRunningLarge = Math.max(maxRunningLarge, runningLarge);
        }
        await waitForPendingWork();
        runningTotal--;
        if (isLargeFile(file)) {
          runningLarge--;
        }
      });
      const files = [...makeLargeFiles(LARGE_FILES_COUNT), ...makeSmallFiles(SMALL_FILES_COUNT)];

      // Act
      const result = await uploadFolderContents({
        tree: makeTree([], files),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });

      // Assert
      expect(result.uploadedFiles).toBe(files.length);
      expect(maxRunningLarge).toBe(FOLDER_MULTIPART_UPLOAD_CONCURRENCY);
      expect(maxRunningTotal).toBe(FOLDER_UPLOAD_CONCURRENCY);
    });

    test('when the large slots are full and more large files wait, then small files still upload', async () => {
      // Arrange
      const releaseLargeUploads: Array<() => void> = [];
      const startedLargeFiles: FolderTreeNode[] = [];
      const finishedSmallFiles: FolderTreeNode[] = [];
      uploadFile.mockImplementation(async (file: FolderTreeNode) => {
        if (!isLargeFile(file)) {
          finishedSmallFiles.push(file);
          return;
        }
        startedLargeFiles.push(file);
        await new Promise<void>((resolve) => releaseLargeUploads.push(resolve));
      });
      const largeFiles = makeLargeFiles(LARGE_FILES_COUNT);
      const smallFiles = makeSmallFiles(SMALL_FILES_COUNT);

      // Act
      const pendingUpload = uploadFolderContents({
        tree: makeTree([], [...largeFiles, ...smallFiles]),
        rootParentUuid: ROOT,
        signal: makeSignal(),
        onProgress,
        uploadFile,
      });
      await waitForPendingWork();

      // Assert
      expect(startedLargeFiles).toHaveLength(FOLDER_MULTIPART_UPLOAD_CONCURRENCY);
      expect(finishedSmallFiles).toHaveLength(smallFiles.length);

      uploadFile.mockResolvedValue(undefined);
      releaseLargeUploads.forEach((release) => release());
      const result = await pendingUpload;
      expect(result.uploadedFiles).toBe(largeFiles.length + smallFiles.length);
    });
  });
});
