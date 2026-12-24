import { renderHook } from '@testing-library/react-native';
import { useAppSelector } from 'src/store/hooks';
import { useDeviceStorageBanner } from './useDeviceStorageBanner';

const mockDispatch = jest.fn();

jest.mock('src/store/hooks', () => ({
  useAppDispatch: () => mockDispatch,
  useAppSelector: jest.fn(),
}));

jest.mock('src/store/slices/photos', () => ({
  photosActions: { setIsDeviceStorageBannerDismissed: (isDismissed: boolean) => ({ isDismissed }) },
}));

const renderBannerHook = (overrides: Record<string, unknown> = {}) => {
  const photos = {
    isICloudDownloadEnabled: true,
    deviceStorageBlockedAssetCount: 10,
    isDeviceStorageBannerDismissed: false,
    ...overrides,
  };
  (useAppSelector as jest.Mock).mockImplementation((selector) => selector({ photos }));
  return renderHook(() => useDeviceStorageBanner()).result.current;
};

describe('banner about a device without space for iCloud downloads', () => {
  test('when some assets do not fit in the device, then it is shown', () => {
    expect(renderBannerHook().isVisible).toBe(true);
  });

  test.each([
    ['no asset is on hold', { deviceStorageBlockedAssetCount: 0 }],
    ['downloading from iCloud is off', { isICloudDownloadEnabled: false }],
    ['the user closed it', { isDeviceStorageBannerDismissed: true }],
  ])('when %s, then it is hidden', (_, overrides) => {
    expect(renderBannerHook(overrides).isVisible).toBe(false);
  });

  test('when the user closes it, then it is marked as closed', () => {
    renderBannerHook().dismiss();

    expect(mockDispatch).toHaveBeenCalledWith({ isDismissed: true });
  });
});
