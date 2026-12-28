import { configureStore } from '@reduxjs/toolkit';
import { render } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Provider } from 'react-redux';

import strings from '../../../assets/lang/strings';
import appService from '../../services/AppService';
import { SettingsScreenProps } from '../../types/navigation';
import SettingsScreen from './index';

jest.mock('@internxt-mobile/contexts/Theme', () => ({
  useTheme: () => ({ theme: 'light', setTheme: jest.fn() }),
}));

jest.mock('../../hooks/useColor', () => ({
  __esModule: true,
  default: () => () => '#000000',
}));

jest.mock('../../hooks/useLanguage', () => ({ useLanguage: jest.fn() }));

jest.mock('../../hooks/useProfileAvatar', () => ({ useProfileAvatar: () => undefined }));

jest.mock('../../hooks/useScreenProtection', () => ({
  useScreenProtection: () => ({ isEnabled: false, setScreenProtection: jest.fn() }),
}));

jest.mock('../PhotosScreen/EnableBackupBottomSheet', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../../components/AppVersionWidget', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../../components/UserProfilePicture', () => ({
  __esModule: true,
  default: () => null,
}));

const SAFE_AREA_METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

const renderSettingsScreen = ({
  hasPhotosAccess,
  isBackupEnabled = false,
}: {
  hasPhotosAccess: boolean;
  isBackupEnabled?: boolean;
}) => {
  const store = configureStore({
    reducer: {
      payments: () => ({ subscription: { type: 'free' }, photosAccess: hasPhotosAccess }),
      photos: () => ({ enabled: isBackupEnabled, networkCondition: 'wifi', isICloudDownloadEnabled: true }),
      storage: () => ({ limit: 1 }),
      drive: () => ({ usage: 0 }),
      auth: () => ({ user: { name: 'Test', lastname: 'User', email: 'user@example.com' } }),
      app: () => ({ language: 'en' }),
      ui: () => ({}),
    },
  });
  const navigation = {
    navigate: jest.fn(),
    goBack: jest.fn(),
    canGoBack: () => false,
  } as unknown as SettingsScreenProps<'SettingsHome'>['navigation'];
  const route = { key: 'settings-home', name: 'SettingsHome' } as SettingsScreenProps<'SettingsHome'>['route'];

  return render(
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <Provider store={store}>
        <SettingsScreen navigation={navigation} route={route} />
      </Provider>
    </SafeAreaProvider>,
  );
};

describe('Turning on the photos backup from the settings', () => {
  beforeEach(() => {
    jest.spyOn(appService, 'isPhotosEnabled', 'get').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('when the plan does not include Photos, then the backup switch cannot be used', () => {
    const screen = renderSettingsScreen({ hasPhotosAccess: false });

    expect(screen.getByLabelText(strings.screens.SettingsScreen.photos.backupTitle).props.disabled).toBe(true);
  });

  test('when the plan includes Photos, then the backup switch can be used', () => {
    const screen = renderSettingsScreen({ hasPhotosAccess: true });

    expect(screen.getByLabelText(strings.screens.SettingsScreen.photos.backupTitle).props.disabled).toBe(false);
  });

  test('when the plan no longer includes Photos but the backup is on, then the backup switch can still turn it off', () => {
    const screen = renderSettingsScreen({ hasPhotosAccess: false, isBackupEnabled: true });

    expect(screen.getByLabelText(strings.screens.SettingsScreen.photos.backupTitle).props.disabled).toBe(false);
  });
});

describe('Choosing whether photos are downloaded from iCloud', () => {
  const findSwitch = (screen: ReturnType<typeof renderSettingsScreen>) =>
    screen.queryByLabelText(strings.screens.SettingsScreen.photos.iCloudDownloadTitle);

  beforeEach(() => {
    jest.spyOn(appService, 'isPhotosEnabled', 'get').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('when the backup is on, then the switch is on by default and can be used', () => {
    const iCloudSwitch = findSwitch(renderSettingsScreen({ hasPhotosAccess: true, isBackupEnabled: true }));

    expect(iCloudSwitch?.props.value).toBe(true);
    expect(iCloudSwitch?.props.disabled).toBe(false);
  });

  test('when the backup is off, then the switch cannot be used', () => {
    const iCloudSwitch = findSwitch(renderSettingsScreen({ hasPhotosAccess: true }));

    expect(iCloudSwitch?.props.disabled).toBe(true);
  });

  test('when the device is not an iPhone, then the switch is not shown', () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'android');

    expect(findSwitch(renderSettingsScreen({ hasPhotosAccess: true, isBackupEnabled: true }))).toBeNull();

    platform.restore();
  });
});
