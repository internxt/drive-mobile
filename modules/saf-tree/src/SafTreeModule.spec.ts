import type * as SafTreeModule from './SafTreeModule';

const TREE_URI = 'content://tree/primary%3ADocuments';
const FOLDER_URI = 'content://tree/primary%3ADocuments/document/primary%3ADocuments%2FPhotos';
const MISSING_MODULE_MESSAGE = 'SafTree native module is not available on this platform';
const CHILDREN = [
  { uri: `${FOLDER_URI}%2Fa.jpg`, name: 'a.jpg', isDirectory: false, size: 10 },
  { uri: `${FOLDER_URI}%2Fsub`, name: 'sub', isDirectory: true, size: null },
];

type SafTreeWrapper = typeof SafTreeModule;

const loadWrapper = (nativeModule: unknown): SafTreeWrapper => {
  let wrapper: SafTreeWrapper | undefined;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { requireOptionalNativeModule } = require('expo-modules-core');
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(nativeModule);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    wrapper = require('./SafTreeModule');
  });
  return wrapper as SafTreeWrapper;
};

jest.mock('expo-modules-core', () => ({ requireOptionalNativeModule: jest.fn() }));

describe('SafTree folder listing', () => {
  test('when the native module is missing, then importing the wrapper does not throw', () => {
    expect(() => loadWrapper(null)).not.toThrow();
  });

  test('when the native module is missing, then listing a folder fails with a clear error', async () => {
    const { listChildren } = loadWrapper(null);

    await expect(listChildren(TREE_URI, FOLDER_URI)).rejects.toThrow(MISSING_MODULE_MESSAGE);
  });

  test('when the native module is available, then listing a folder passes both addresses to it and returns its result', async () => {
    const nativeListChildren = jest.fn().mockResolvedValue(CHILDREN);
    const { listChildren } = loadWrapper({ listChildren: nativeListChildren });

    const result = await listChildren(TREE_URI, FOLDER_URI);

    expect(nativeListChildren).toHaveBeenCalledWith(TREE_URI, FOLDER_URI);
    expect(result).toEqual(CHILDREN);
  });
});
