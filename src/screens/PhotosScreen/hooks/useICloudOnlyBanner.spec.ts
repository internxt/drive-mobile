import { renderHook } from '@testing-library/react-native';
import { useAppSelector } from 'src/store/hooks';
import { useICloudOnlyBanner } from './useICloudOnlyBanner';

const mockDispatch = jest.fn();

jest.mock('src/store/hooks', () => ({
  useAppDispatch: () => mockDispatch,
  useAppSelector: jest.fn(),
}));

jest.mock('src/store/slices/photos', () => ({
  dismissICloudOnlyBannerThunk: () => 'dismiss-banner',
}));

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 0, 31);

const renderBannerHook = (overrides: Record<string, unknown> = {}) => {
  const photos = {
    isICloudDownloadEnabled: false,
    iCloudOnlyAssetCount: 10,
    isICloudOnlyBannerDismissedInSession: false,
    iCloudOnlyBannerDismissal: null,
    ...overrides,
  };
  (useAppSelector as jest.Mock).mockImplementation((selector) => selector({ photos }));
  return renderHook(() => useICloudOnlyBanner()).result.current;
};

const isBannerVisible = (overrides?: Record<string, unknown>): boolean => renderBannerHook(overrides).isVisible;

describe('banner about assets that are only in iCloud', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('when downloading is off and some assets are only in iCloud, then it is shown', () => {
    expect(isBannerVisible()).toBe(true);
  });

  test('when the user closes it, then the dismissal is saved', () => {
    renderBannerHook().dismiss();

    expect(mockDispatch).toHaveBeenCalledWith('dismiss-banner');
  });

  test('when downloading is on, then it is hidden', () => {
    expect(isBannerVisible({ isICloudDownloadEnabled: true })).toBe(false);
  });

  test('when no asset is on hold, then it is hidden', () => {
    expect(isBannerVisible({ iCloudOnlyAssetCount: 0 })).toBe(false);
  });

  test('when the user closed it in this session, then it stays hidden even with many more assets', () => {
    expect(
      isBannerVisible({
        isICloudOnlyBannerDismissedInSession: true,
        iCloudOnlyBannerDismissal: { dismissedAt: NOW, assetCount: 10 },
        iCloudOnlyAssetCount: 500,
      }),
    ).toBe(false);
  });

  test.each([
    ['less than a month ago with few new assets', 29, 59, false],
    ['a month ago', 30, 10, true],
    ['recently but many more assets are affected', 1, 60, true],
  ])('when the user closed it %s, then it is shown only if it is due', (_, daysAgo, assetCount, isVisible) => {
    expect(
      isBannerVisible({
        iCloudOnlyBannerDismissal: { dismissedAt: NOW - daysAgo * DAY_MS, assetCount: 10 },
        iCloudOnlyAssetCount: assetCount,
      }),
    ).toBe(isVisible);
  });
});
