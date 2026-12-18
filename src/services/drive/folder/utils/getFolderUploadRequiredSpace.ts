export interface FolderUploadRequiredSpaceParams {
  fileSizes: number[];
  concurrentUploads: number;
  concurrentMultipartUploads: number;
  multipartThreshold: number;
  tempCopiesPerFile: number;
}

/**
 * Sums the sizes of the files that can upload at the same time, times the temporary copies each one needs.
 * At most `concurrentMultipartUploads` of them are files above `multipartThreshold`; the remaining slots
 * up to `concurrentUploads` take the largest files at or below it.
 */
export const getFolderUploadRequiredSpace = ({
  fileSizes,
  concurrentUploads,
  concurrentMultipartUploads,
  multipartThreshold,
  tempCopiesPerFile,
}: FolderUploadRequiredSpaceParams): number => {
  const sizesLargestFirst = [...fileSizes].sort((first, second) => second - first);
  const multipartSizes = sizesLargestFirst
    .filter((size) => size > multipartThreshold)
    .slice(0, concurrentMultipartUploads);
  const singleSizes = sizesLargestFirst
    .filter((size) => size <= multipartThreshold)
    .slice(0, Math.max(concurrentUploads - multipartSizes.length, 0));
  const concurrentSizesTotal = [...multipartSizes, ...singleSizes].reduce((total, size) => total + size, 0);
  return concurrentSizesTotal * tempCopiesPerFile;
};
