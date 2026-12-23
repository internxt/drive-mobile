import uuid from 'react-native-uuid';

export const buildFolderUploadTempFileName = (uploadId: string, extension: string): string => {
  const baseName = `${uploadId}_${uuid.v4()}`;
  return extension ? `${baseName}.${extension}` : baseName;
};
