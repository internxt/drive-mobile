import { StorageAccessFramework } from 'expo-file-system/legacy';
import { uploadFolderContents } from 'src/services/drive/folder/folderOrchestration.service';
import fileSystemService from 'src/services/FileSystemService';
import { FolderTreeNode } from 'src/types/drive/folderUpload';
import { uploadFolderFileAndroid } from './useFolderUpload';

jest.mock('expo-file-system/legacy', () => ({ StorageAccessFramework: { copyAsync: jest.fn() } }));
jest.mock('@react-native-documents/picker', () => ({ pickDirectory: jest.fn() }));
jest.mock('@internxt-mobile/hooks/drive', () => ({ useDrive: jest.fn() }));
jest.mock('src/services/FileSystemService', () => ({
  __esModule: true,
  default: {
    tmpFilePath: (name: string) => `/tmp/${name}`,
    pathToUri: (path: string) => `file://${path}`,
    unlinkIfExists: jest.fn().mockResolvedValue(true),
  },
}));

const mockCopyAsync = StorageAccessFramework.copyAsync as jest.Mock;
const mockUnlinkIfExists = fileSystemService.unlinkIfExists as jest.Mock;

const makeFile = (name: string): FolderTreeNode => ({
  relativePath: name,
  parentPath: '',
  name,
  isDirectory: false,
  size: 10,
  uri: `content://folder/${name}`,
});

describe('uploading the files of a folder on Android', () => {
  const uploadEntry = jest.fn();

  const uploadFiles = (files: FolderTreeNode[], signal: AbortSignal) =>
    uploadFolderContents({
      tree: { dirs: [], files },
      rootParentUuid: 'root-folder',
      signal,
      onProgress: jest.fn(),
      uploadFile: (file, parentUuid, uploadSignal) =>
        uploadFolderFileAndroid(file, parentUuid, uploadSignal, 'upload-1', uploadEntry, jest.fn(), jest.fn()),
    });

  beforeEach(() => {
    jest.clearAllMocks();
    mockCopyAsync.mockResolvedValue(undefined);
    uploadEntry.mockResolvedValue({});
  });

  test('when the user cancels while the last file is being copied, then the upload counts as cancelled and the file is not counted as uploaded', async () => {
    const abortController = new AbortController();
    mockCopyAsync.mockImplementation(async () => abortController.abort());

    const folderUploadResult = await uploadFiles([makeFile('a.txt')], abortController.signal);

    expect(folderUploadResult).toMatchObject({ cancelled: true, uploadedFiles: 0, failedFiles: 0 });
    expect(uploadEntry).not.toHaveBeenCalled();
    expect(mockUnlinkIfExists).toHaveBeenCalledTimes(1);
  });

  test('when nobody cancels, then every file is uploaded and its temporary copy is deleted', async () => {
    const folderUploadResult = await uploadFiles([makeFile('a.txt'), makeFile('b.txt')], new AbortController().signal);

    expect(folderUploadResult).toMatchObject({ cancelled: false, uploadedFiles: 2, failedFiles: 0 });
    expect(mockUnlinkIfExists).toHaveBeenCalledTimes(2);
  });
});
