import { useCallback } from 'react';
import { useAppDispatch, useAppSelector } from 'src/store/hooks';
import { photosActions } from 'src/store/slices/photos';

/** Tells whether to show the banner about assets that can't be downloaded from iCloud because the device is full. */
export const useDeviceStorageBanner = (): { isVisible: boolean; dismiss: () => void } => {
  const dispatch = useAppDispatch();
  const isVisible = useAppSelector(
    ({ photos }) =>
      photos.isICloudDownloadEnabled &&
      photos.deviceStorageBlockedAssetCount > 0 &&
      !photos.isDeviceStorageBannerDismissed,
  );

  const dismiss = useCallback(() => {
    dispatch(photosActions.setIsDeviceStorageBannerDismissed(true));
  }, [dispatch]);

  return { isVisible, dismiss };
};
