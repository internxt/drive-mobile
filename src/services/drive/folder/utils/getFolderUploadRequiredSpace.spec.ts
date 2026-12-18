import { getFolderUploadRequiredSpace } from './getFolderUploadRequiredSpace';

const THRESHOLD = 100;
const CONCURRENT_UPLOADS = 6;
const CONCURRENT_MULTIPART_UPLOADS = 3;

const getRequiredSpace = (fileSizes: number[], tempCopiesPerFile = 1) =>
  getFolderUploadRequiredSpace({
    fileSizes,
    concurrentUploads: CONCURRENT_UPLOADS,
    concurrentMultipartUploads: CONCURRENT_MULTIPART_UPLOADS,
    multipartThreshold: THRESHOLD,
    tempCopiesPerFile,
  });

describe('Getting the device space a folder upload needs', () => {
  test('when there are only small files, then the six largest are added', () => {
    expect(getRequiredSpace([1, 2, 3, 4, 5, 6, 7, 8])).toBe(3 + 4 + 5 + 6 + 7 + 8);
  });

  test('when there are only large files, then only the three largest are added', () => {
    expect(getRequiredSpace([150, 160, 170, 180, 190])).toBe(170 + 180 + 190);
  });

  test('when there are many large and small files, then the three largest of each kind are added', () => {
    const largeSizes = [150, 160, 170, 180];
    const smallSizes = [10, 20, 30, 40, 50];

    expect(getRequiredSpace([...smallSizes, ...largeSizes])).toBe(160 + 170 + 180 + 30 + 40 + 50);
  });

  test('when there are few large files, then the free slots are filled with the largest small files', () => {
    expect(getRequiredSpace([150, 10, 20, 30, 40, 50, 60])).toBe(150 + 20 + 30 + 40 + 50 + 60);
  });

  test('when there are no files, then no space is needed', () => {
    expect(getRequiredSpace([], 2)).toBe(0);
  });

  test('when each file needs several temporary copies, then the total is multiplied by them', () => {
    expect(getRequiredSpace([10, 20], 2)).toBe(60);
  });

  test('when the space is calculated, then the list of sizes keeps its order', () => {
    const fileSizes = [5, 400, 10];

    getRequiredSpace(fileSizes);

    expect(fileSizes).toEqual([5, 400, 10]);
  });
});
