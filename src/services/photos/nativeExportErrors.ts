import type { UploadBlockReason } from './database/photosLocalDB';

const NETWORK_ACCESS_REQUIRED_CODE = 'NETWORK_ACCESS_REQUIRED';

/**
 * Returns why a native export has to wait, or null when it failed for any other reason.
 *
 * @param wasDownloadAllowed - Whether the export could download the original from iCloud.
 */
export const getExportBlockReason = (error: unknown, wasDownloadAllowed: boolean): UploadBlockReason | null => {
  const code = (error as { code?: string } | undefined)?.code;
  if (!wasDownloadAllowed && code === NETWORK_ACCESS_REQUIRED_CODE) {
    return 'icloud_only';
  }
  return null;
};

/** Whether the reason still holds with the current setting, which may have changed during the export. */
export const isBlockReasonCurrent = (blockReason: UploadBlockReason, isICloudDownloadEnabled: boolean): boolean =>
  blockReason === 'icloud_only' && !isICloudDownloadEnabled;
