import { useCallback } from 'react';
import { useAppDispatch, useAppSelector } from 'src/store/hooks';
import { dismissICloudOnlyBannerThunk, ICloudOnlyBannerDismissal } from 'src/store/slices/photos';

const REAPPEAR_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const REAPPEAR_AFTER_NEW_ASSET_COUNT = 50;

const canReappear = (dismissal: ICloudOnlyBannerDismissal | null, assetCount: number): boolean => {
  if (!dismissal) {
    return true;
  }
  const hasWaitedEnough = Date.now() - dismissal.dismissedAt >= REAPPEAR_AFTER_MS;
  const hasManyNewAssets = assetCount - dismissal.assetCount >= REAPPEAR_AFTER_NEW_ASSET_COUNT;
  return hasWaitedEnough || hasManyNewAssets;
};

/**
 * Tells whether to show the banner about assets that are only in iCloud. Once dismissed, it stays hidden until the
 * app is reopened after a month or with many more assets affected.
 */
export const useICloudOnlyBanner = (): { isVisible: boolean; dismiss: () => void } => {
  const dispatch = useAppDispatch();
  const isICloudDownloadEnabled = useAppSelector((state) => state.photos.isICloudDownloadEnabled);
  const iCloudOnlyAssetCount = useAppSelector((state) => state.photos.iCloudOnlyAssetCount);
  const isDismissedInSession = useAppSelector((state) => state.photos.isICloudOnlyBannerDismissedInSession);
  const dismissal = useAppSelector((state) => state.photos.iCloudOnlyBannerDismissal);

  const isVisible =
    !isICloudDownloadEnabled &&
    iCloudOnlyAssetCount > 0 &&
    !isDismissedInSession &&
    canReappear(dismissal, iCloudOnlyAssetCount);

  const dismiss = useCallback(() => {
    dispatch(dismissICloudOnlyBannerThunk());
  }, [dispatch]);

  return { isVisible, dismiss };
};
