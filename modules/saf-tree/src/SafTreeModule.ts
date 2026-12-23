import { requireOptionalNativeModule } from 'expo-modules-core';

export type SafTreeChild = {
  uri: string;
  name: string;
  isDirectory: boolean;
  size: number | null;
};

interface SafTreeModuleType {
  listChildren(treeUri: string, folderUri: string): Promise<SafTreeChild[]>;
}

const nativeModule = requireOptionalNativeModule<SafTreeModuleType>('SafTree');

export const listChildren = async (treeUri: string, folderUri: string): Promise<SafTreeChild[]> => {
  if (!nativeModule) {
    throw new Error('SafTree native module is not available on this platform');
  }
  return nativeModule.listChildren(treeUri, folderUri);
};
