import * as RNFS from '@dr.pogodin/react-native-fs';
import { listChildren } from '../../../../modules/saf-tree';
import { FolderTree, FolderTreeNode } from '../../../types/drive/folderUpload';
import { FolderReadError } from './errors';

type TraverseContext = {
  dirPath: string;
  rootPath: string;
  result: FolderTree;
  fileCount: number;
  onFilesFound?: (fileCount: number) => void;
  signal?: AbortSignal;
};

export const throwIfScanCancelled = (signal?: AbortSignal) => {
  if (signal?.aborted) {
    throw new DOMException('Folder scan cancelled', 'AbortError');
  }
};

const traverseFileUri = async ({
  dirPath,
  rootPath,
  result,
  fileCount,
  onFilesFound,
  signal,
}: TraverseContext): Promise<number> => {
  throwIfScanCancelled(signal);

  const items = await RNFS.readDir(dirPath).catch((error: unknown) => {
    throw new FolderReadError(dirPath.slice(rootPath.length + 1), error);
  });
  throwIfScanCancelled(signal);

  for (const item of items) {
    const isDirectory = item.isDirectory();
    const relativePath = item.path.slice(rootPath.length + 1);
    const parentPath = relativePath.includes('/') ? relativePath.slice(0, relativePath.lastIndexOf('/')) : '';

    const node: FolderTreeNode = {
      relativePath,
      parentPath,
      name: item.name,
      isDirectory,
      size: isDirectory ? 0 : Number(item.size),
      uri: `file://${item.path}`,
    };

    if (isDirectory) {
      result.dirs.push(node);
      fileCount = await traverseFileUri({ dirPath: item.path, rootPath, result, fileCount, onFilesFound, signal });
    } else {
      fileCount++;
      result.files.push(node);
    }
  }

  onFilesFound?.(fileCount);

  return fileCount;
};

/**
 * Traverses a SAF folder recursively with one provider query per folder.
 *
 * Checks signal.aborted before and after each query and before each item so
 * cancellation takes effect within one loop tick.
 */
const traverseSafChildren = async (
  treeUri: string,
  folderUri: string,
  currentRelativePath: string,
  result: FolderTree,
  fileCount: number,
  signal?: AbortSignal,
  onFilesFound?: (fileCount: number) => void,
): Promise<number> => {
  throwIfScanCancelled(signal);

  const children = await listChildren(treeUri, folderUri).catch((error: unknown) => {
    throw new FolderReadError(currentRelativePath, error);
  });
  throwIfScanCancelled(signal);

  for (const child of children) {
    throwIfScanCancelled(signal);

    const relativePath = currentRelativePath ? `${currentRelativePath}/${child.name}` : child.name;
    const parentPath = currentRelativePath;

    if (child.isDirectory) {
      result.dirs.push({ relativePath, parentPath, name: child.name, isDirectory: true, size: 0, uri: child.uri });
      fileCount = await traverseSafChildren(treeUri, child.uri, relativePath, result, fileCount, signal, onFilesFound);
      continue;
    }

    fileCount++;
    result.files.push({
      relativePath,
      parentPath,
      name: child.name,
      isDirectory: false,
      size: child.size ?? 0,
      uri: child.uri,
    });
  }

  onFilesFound?.(fileCount);

  return fileCount;
};

/**
 * Traverses a folder URI and returns all dirs and files separated.
 * Dirs are collected in DFS pre-order so each parent is always listed before its children.
 *
 * @param uri - The folder URI to traverse
 * @param onFilesFound - Called after each folder is read with the total number of files found so far
 * @returns An object with all discovered dirs and files as {@link FolderTreeNode} entries.
 * @throws {FolderReadError} When the folder or one of its subfolders cannot be listed.
 * @throws {Error} When the URI scheme is not supported.
 */
const traverseFolder = async (
  uri: string,
  signal?: AbortSignal,
  onFilesFound?: (fileCount: number) => void,
): Promise<FolderTree> => {
  if (uri.startsWith('file://')) {
    const rootPath = decodeURIComponent(uri.replace('file://', '').replace(/\/$/, ''));
    const result: FolderTree = { dirs: [], files: [] };
    await traverseFileUri({ dirPath: rootPath, rootPath, result, fileCount: 0, onFilesFound, signal });
    return result;
  }

  if (uri.startsWith('content://')) {
    const result: FolderTree = { dirs: [], files: [] };
    await traverseSafChildren(uri, uri, '', result, 0, signal, onFilesFound);
    return result;
  }

  throw new Error(`Unsupported URI scheme: ${uri}`);
};

export const folderTraversalService = {
  traverseFolder,
};
