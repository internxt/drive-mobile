import { listChildren } from '../../../../modules/saf-tree';
import { FolderReadError } from './errors';
import { folderTraversalService } from './folderTraversal.service';

const mockReadDir = jest.fn();
const mockListChildren = listChildren as jest.Mock;

jest.mock('@dr.pogodin/react-native-fs', () => ({
  readDir: (...args: unknown[]) => mockReadDir(...args),
}));

const mockFile = (name: string, path: string, size = 1024) => ({
  name,
  path,
  size,
  isFile: () => true,
  isDirectory: () => false,
});

const mockDir = (name: string, path: string) => ({
  name,
  path,
  size: 0,
  isFile: () => false,
  isDirectory: () => true,
});

describe('folderTraversalService.traverseFolder', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('when the URI uses the file:// scheme', () => {
    test('when the folder is empty, then it returns empty dirs and files arrays', async () => {
      mockReadDir.mockResolvedValue([]);

      const result = await folderTraversalService.traverseFolder('file:///var/mobile/Photos');

      expect(result).toEqual({ dirs: [], files: [] });
    });

    test('when the folder contains only files, then it returns them with correct relativePath and parentPath', async () => {
      mockReadDir.mockResolvedValue([
        mockFile('photo1.jpg', '/var/mobile/Photos/photo1.jpg', 2048),
        mockFile('photo2.jpg', '/var/mobile/Photos/photo2.jpg', 3072),
      ]);

      const result = await folderTraversalService.traverseFolder('file:///var/mobile/Photos');

      expect(result.dirs).toEqual([]);
      expect(result.files).toEqual([
        {
          relativePath: 'photo1.jpg',
          parentPath: '',
          name: 'photo1.jpg',
          isDirectory: false,
          size: 2048,
          uri: 'file:///var/mobile/Photos/photo1.jpg',
        },
        {
          relativePath: 'photo2.jpg',
          parentPath: '',
          name: 'photo2.jpg',
          isDirectory: false,
          size: 3072,
          uri: 'file:///var/mobile/Photos/photo2.jpg',
        },
      ]);
    });

    test('when the folder has nested subdirectories, then it traverses all levels in DFS pre-order with correct relativePath and parentPath', async () => {
      const root = '/var/mobile/Root';

      mockReadDir.mockImplementation((path: string) => {
        if (path === root) {
          return Promise.resolve([mockDir('level1', `${root}/level1`), mockFile('root.txt', `${root}/root.txt`, 100)]);
        }
        if (path === `${root}/level1`) {
          return Promise.resolve([
            mockDir('level2', `${root}/level1/level2`),
            mockFile('l1.txt', `${root}/level1/l1.txt`, 200),
          ]);
        }
        if (path === `${root}/level1/level2`) {
          return Promise.resolve([mockFile('deep.txt', `${root}/level1/level2/deep.txt`, 300)]);
        }
        return Promise.resolve([]);
      });

      const result = await folderTraversalService.traverseFolder(`file://${root}`);

      expect(result.dirs).toEqual([
        {
          relativePath: 'level1',
          parentPath: '',
          name: 'level1',
          isDirectory: true,
          size: 0,
          uri: `file://${root}/level1`,
        },
        {
          relativePath: 'level1/level2',
          parentPath: 'level1',
          name: 'level2',
          isDirectory: true,
          size: 0,
          uri: `file://${root}/level1/level2`,
        },
      ]);

      expect(result.files).toEqual([
        {
          relativePath: 'level1/level2/deep.txt',
          parentPath: 'level1/level2',
          name: 'deep.txt',
          isDirectory: false,
          size: 300,
          uri: `file://${root}/level1/level2/deep.txt`,
        },
        {
          relativePath: 'level1/l1.txt',
          parentPath: 'level1',
          name: 'l1.txt',
          isDirectory: false,
          size: 200,
          uri: `file://${root}/level1/l1.txt`,
        },
        {
          relativePath: 'root.txt',
          parentPath: '',
          name: 'root.txt',
          isDirectory: false,
          size: 100,
          uri: `file://${root}/root.txt`,
        },
      ]);
    });

    test('when a folder contains more than 3000 files, then all of them are scanned', async () => {
      const files = Array.from({ length: 3001 }, (_, i) => mockFile(`file${i}.txt`, `/var/mobile/Big/file${i}.txt`));
      mockReadDir.mockResolvedValue(files);

      const result = await folderTraversalService.traverseFolder('file:///var/mobile/Big');

      expect(result.files).toHaveLength(3001);
    });

    test('when files are found in nested folders, then the running total is reported after each folder is read', async () => {
      const root = '/var/mobile/Docs';
      const onFilesFound = jest.fn();
      mockReadDir.mockImplementation(async (path: string) => {
        if (path === root) {
          return [
            mockFile('a.txt', `${root}/a.txt`),
            mockDir('sub', `${root}/sub`),
            mockFile('b.txt', `${root}/b.txt`),
          ];
        }
        return [mockFile('c.txt', `${root}/sub/c.txt`), mockFile('d.txt', `${root}/sub/d.txt`)];
      });

      await folderTraversalService.traverseFolder(`file://${root}`, undefined, onFilesFound);

      expect(onFilesFound.mock.calls.map(([fileCount]) => fileCount)).toEqual([3, 4]);
    });

    test('when the root path contains percent-encoded characters, then it decodes them before reading', async () => {
      mockReadDir.mockResolvedValue([mockFile('a.txt', '/var/mobile/My Folder/a.txt', 10)]);

      const result = await folderTraversalService.traverseFolder('file:///var/mobile/My%20Folder');

      expect(result.files[0].relativePath).toBe('a.txt');
      expect(result.files[0].parentPath).toBe('');
      expect(result.files[0].uri).toBe('file:///var/mobile/My Folder/a.txt');
    });

    test('when the scan of a device folder is cancelled, then it stops with a cancellation error', async () => {
      const controller = new AbortController();
      controller.abort();
      mockReadDir.mockResolvedValue([]);

      await expect(
        folderTraversalService.traverseFolder('file:///var/mobile/docs', controller.signal),
      ).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(mockReadDir).not.toHaveBeenCalled();
    });

    test('when the scan is cancelled while a device folder is being read, then the scan stops without reporting its files', async () => {
      const controller = new AbortController();
      const onFilesFound = jest.fn();
      let resolveReadDir: (entries: unknown[]) => void = () => undefined;
      mockReadDir.mockReturnValue(
        new Promise((resolve) => {
          resolveReadDir = resolve;
        }),
      );

      const scan = folderTraversalService.traverseFolder('file:///some/root', controller.signal, onFilesFound);
      controller.abort();
      resolveReadDir([mockFile('a.txt', '/some/root/a.txt')]);

      await expect(scan).rejects.toMatchObject({ name: 'AbortError' });
      expect(onFilesFound).not.toHaveBeenCalled();
    });
  });

  describe('when the URI uses the content:// scheme', () => {
    const treeUri = 'content://com.android.externalstorage.documents/tree/primary%3ADownload';
    const documentUri = (path: string) => `${treeUri}/document/primary%3ADownload%2F${encodeURIComponent(path)}`;

    const safFile = (path: string, size: number | null = 1024) => ({
      uri: documentUri(path),
      name: path.split('/').pop() as string,
      isDirectory: false,
      size,
    });
    const safDir = (path: string) => ({
      uri: documentUri(path),
      name: path.split('/').pop() as string,
      isDirectory: true,
      size: null,
    });

    test('when the folder is empty, then it returns empty dirs and files arrays', async () => {
      mockListChildren.mockResolvedValue([]);

      const result = await folderTraversalService.traverseFolder(treeUri);

      expect(result).toEqual({ dirs: [], files: [] });
    });

    test('when the folder contains only files, then it returns them with correct relativePath and parentPath', async () => {
      const file1 = safFile('photo1.jpg', 2048);
      const file2 = safFile('photo2.jpg', 3072);
      mockListChildren.mockResolvedValue([file1, file2]);

      const result = await folderTraversalService.traverseFolder(treeUri);

      expect(result.dirs).toEqual([]);
      expect(result.files).toEqual([
        {
          relativePath: 'photo1.jpg',
          parentPath: '',
          name: 'photo1.jpg',
          isDirectory: false,
          size: 2048,
          uri: file1.uri,
        },
        {
          relativePath: 'photo2.jpg',
          parentPath: '',
          name: 'photo2.jpg',
          isDirectory: false,
          size: 3072,
          uri: file2.uri,
        },
      ]);
      expect(mockListChildren).toHaveBeenCalledTimes(1);
    });

    test('when the folder has nested subdirectories, then it traverses all levels in DFS pre-order with correct relativePath and parentPath', async () => {
      const level1 = safDir('level1');
      const level2 = safDir('level1/level2');
      const deepFile = safFile('level1/level2/deep.txt', 300);
      const level1File = safFile('level1/l1.txt', 200);
      const rootFile = safFile('root.txt', 100);

      mockListChildren.mockImplementation((_tree: string, folder: string) => {
        if (folder === treeUri) {
          return Promise.resolve([level1, rootFile]);
        }
        if (folder === level1.uri) {
          return Promise.resolve([level2, level1File]);
        }
        if (folder === level2.uri) {
          return Promise.resolve([deepFile]);
        }
        return Promise.resolve([]);
      });

      const result = await folderTraversalService.traverseFolder(treeUri);

      expect(result.dirs).toEqual([
        { relativePath: 'level1', parentPath: '', name: 'level1', isDirectory: true, size: 0, uri: level1.uri },
        {
          relativePath: 'level1/level2',
          parentPath: 'level1',
          name: 'level2',
          isDirectory: true,
          size: 0,
          uri: level2.uri,
        },
      ]);
      expect(result.files).toEqual([
        {
          relativePath: 'level1/level2/deep.txt',
          parentPath: 'level1/level2',
          name: 'deep.txt',
          isDirectory: false,
          size: 300,
          uri: deepFile.uri,
        },
        {
          relativePath: 'level1/l1.txt',
          parentPath: 'level1',
          name: 'l1.txt',
          isDirectory: false,
          size: 200,
          uri: level1File.uri,
        },
        {
          relativePath: 'root.txt',
          parentPath: '',
          name: 'root.txt',
          isDirectory: false,
          size: 100,
          uri: rootFile.uri,
        },
      ]);
      expect(mockListChildren).toHaveBeenNthCalledWith(1, treeUri, treeUri);
      expect(mockListChildren).toHaveBeenNthCalledWith(2, treeUri, level1.uri);
      expect(mockListChildren).toHaveBeenNthCalledWith(3, treeUri, level2.uri);
    });

    test('when the provider reports no size for a file, then it is recorded as zero bytes', async () => {
      mockListChildren.mockResolvedValue([safFile('virtual.gdoc', null)]);

      const result = await folderTraversalService.traverseFolder(treeUri);

      expect(result.files[0].size).toBe(0);
    });

    test('when listing a folder fails, then the scan fails with that error', async () => {
      const listError = new Error('Provider unavailable');
      mockListChildren.mockRejectedValue(listError);

      await expect(folderTraversalService.traverseFolder(treeUri)).rejects.toMatchObject({
        name: 'FolderReadError',
        cause: listError,
      });
    });

    test('when the chosen folder cannot be read, then the error points at the chosen folder itself', async () => {
      mockListChildren.mockRejectedValue(new Error('Provider unavailable'));

      const scan = folderTraversalService.traverseFolder(treeUri);

      await expect(scan).rejects.toBeInstanceOf(FolderReadError);
      await expect(scan).rejects.toMatchObject({ folderPath: '' });
    });

    test('when a folder two levels deep cannot be read, then the error reports its full path', async () => {
      const outer = safDir('outer');
      const inner = safDir('outer/inner');
      const listError = new Error('Provider unavailable');
      mockListChildren.mockImplementation((_tree: string, folder: string) => {
        if (folder === treeUri) {
          return Promise.resolve([outer]);
        }
        if (folder === outer.uri) {
          return Promise.resolve([inner]);
        }
        return Promise.reject(listError);
      });

      await expect(folderTraversalService.traverseFolder(treeUri)).rejects.toMatchObject({
        folderPath: 'outer/inner',
        cause: listError,
      });
    });

    test('when a folder contains more than 3000 files, then all of them are scanned', async () => {
      mockListChildren.mockResolvedValue(Array.from({ length: 3001 }, (_, i) => safFile(`file${i}.txt`)));

      const result = await folderTraversalService.traverseFolder(treeUri);

      expect(result.files).toHaveLength(3001);
    });

    test('when files are found in nested folders, then the running total is reported after each folder is listed', async () => {
      const subfolder = safDir('sub');
      const onFilesFound = jest.fn();
      mockListChildren.mockImplementation(async (_treeUri: string, folderUri: string) => {
        if (folderUri === subfolder.uri) {
          return [safFile('sub/c.txt'), safFile('sub/d.txt')];
        }
        return [safFile('a.txt'), subfolder, safFile('b.txt')];
      });

      await folderTraversalService.traverseFolder(treeUri, undefined, onFilesFound);

      expect(onFilesFound.mock.calls.map(([fileCount]) => fileCount)).toEqual([3, 4]);
    });

    describe('Cancellation via AbortSignal', () => {
      test('when the signal is aborted before traversal starts, then it throws an AbortError immediately', async () => {
        const controller = new AbortController();
        controller.abort();
        mockListChildren.mockResolvedValue([safFile('file.txt')]);

        await expect(folderTraversalService.traverseFolder(treeUri, controller.signal)).rejects.toMatchObject({
          name: 'AbortError',
        });
        expect(mockListChildren).not.toHaveBeenCalled();
      });

      test('when the signal is aborted mid-traversal, then it stops processing remaining folders', async () => {
        const controller = new AbortController();
        const firstDir = safDir('first');
        const secondDir = safDir('second');
        mockListChildren.mockImplementation((_tree: string, folder: string) => {
          if (folder === treeUri) {
            return Promise.resolve([firstDir, secondDir]);
          }
          controller.abort();
          return Promise.resolve([]);
        });

        await expect(folderTraversalService.traverseFolder(treeUri, controller.signal)).rejects.toMatchObject({
          name: 'AbortError',
        });
        expect(mockListChildren).toHaveBeenCalledTimes(2);
      });

      test('when the user cancels while an empty folder is being read, then the scan stops as cancelled', async () => {
        const controller = new AbortController();
        let finishReading: (children: unknown[]) => void = () => undefined;
        mockListChildren.mockReturnValue(
          new Promise((resolve) => {
            finishReading = resolve;
          }),
        );

        const scan = folderTraversalService.traverseFolder(treeUri, controller.signal);
        controller.abort();
        finishReading([]);

        await expect(scan).rejects.toMatchObject({ name: 'AbortError' });
      });
    });
  });

  describe('when a folder on iOS cannot be read', () => {
    test('when a subfolder cannot be read, then the error reports its path inside the chosen folder', async () => {
      const root = '/var/mobile/Root';
      const listError = new Error('Permission denied');
      mockReadDir.mockImplementation((path: string) => {
        if (path === root) {
          return Promise.resolve([mockDir('outer', `${root}/outer`)]);
        }
        return Promise.reject(listError);
      });

      await expect(folderTraversalService.traverseFolder(`file://${root}`)).rejects.toMatchObject({
        name: 'FolderReadError',
        folderPath: 'outer',
        cause: listError,
      });
    });
  });

  describe('when the URI uses an unsupported scheme', () => {
    test('when traverseFolder is called, then it throws an unsupported scheme error', async () => {
      await expect(folderTraversalService.traverseFolder('ftp://example.com/folder')).rejects.toThrow(
        'Unsupported URI scheme',
      );
    });
  });
});
