import { buildFolderUploadTempFileName } from './buildFolderUploadTempFileName';

const MAX_TEMP_FILE_NAME_LENGTH = 80;

describe('Building the temporary file name of a folder upload', () => {
  test('when two files share the same extension, then each one gets a different temporary name', () => {
    const firstName = buildFolderUploadTempFileName('upload-1', 'md');
    const secondName = buildFolderUploadTempFileName('upload-1', 'md');

    expect(firstName).not.toBe(secondName);
  });

  test('when the file has an extension, then the temporary name starts with the upload and keeps the extension', () => {
    const name = buildFolderUploadTempFileName('upload-1', 'md');

    expect(name.startsWith('upload-1_')).toBe(true);
    expect(name.endsWith('.md')).toBe(true);
  });

  test('when the file has no extension, then the temporary name has no trailing dot', () => {
    const name = buildFolderUploadTempFileName('upload-1', '');

    expect(name.endsWith('.')).toBe(false);
    expect(name.includes('.')).toBe(false);
  });

  test('when the temporary name is built, then its length stays within a fixed bound', () => {
    const name = buildFolderUploadTempFileName('upload-1', 'md');

    expect(name.length).toBeLessThanOrEqual(MAX_TEMP_FILE_NAME_LENGTH);
  });
});
