import { createNavigationContainerRef, NavigationContainer } from '@react-navigation/native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';

import { SharedFile } from '../shareExtension/types';
import { RootStackParamList } from '../types/navigation';
import RootNavigator from './RootNavigator';

const mockOpenLoginLabel = 'Open Internxt login';
const PHOTO_SIZE_BYTES = 2048;

let mockIsLoggedIn = false;

jest.mock('../store/hooks', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) => selector({ auth: { loggedIn: mockIsLoggedIn } }),
}));
jest.mock('../hooks/useDeepLinks', () => ({ useDeepLinks: jest.fn() }));
jest.mock('../shareExtension/hooks/useIosPendingShareHandoff', () => ({ useIosPendingShareHandoff: jest.fn() }));

jest.mock('../screens/SignInScreen', () => ({ __esModule: true, default: () => null }));
jest.mock('../screens/WebLoginScreen', () => ({ __esModule: true, default: () => null }));
jest.mock('../screens/DebugScreen', () => ({ __esModule: true, default: () => null }));
jest.mock('./TabExplorerNavigator', () => ({ __esModule: true, default: () => null }));
jest.mock('./SettingsNavigator', () => ({ SettingsNavigator: () => null }));
jest.mock('../screens/common/TrashScreen', () => ({ TrashScreen: () => null }));
jest.mock('../screens/drive/DrivePreviewScreen', () => ({ DrivePreviewScreen: () => null }));
jest.mock('../screens/mail/ComposeEmailScreen', () => ({ ComposeEmailScreen: () => null }));
jest.mock('../screens/PhotoPreviewScreen', () => ({ PhotoPreviewScreen: () => null }));
jest.mock('../screens/DeactivatedAccountScreen', () => ({ DeactivatedAccountScreen: () => null }));
jest.mock('../screens/LargeShareUpload/LargeShareUploadScreen', () => ({ LargeShareUploadScreen: () => null }));

jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
jest.mock('../services/ErrorService', () => ({ __esModule: true, default: { reportError: jest.fn() } }));
jest.mock('../shareExtension/theme', () => ({ useShareColors: () => ({ surface: '#fff', primary: '#00f' }) }));
jest.mock('../shareExtension/hooks/useShareExtension.android', () => ({
  useShareExtension: () => ({ status: 'unauthenticated', sharedFiles: [] }),
}));
jest.mock('../shareExtension/hooks/useShareUpload', () => ({ useShareUpload: () => ({}) }));
jest.mock('../shareExtension/screens/DriveScreen', () => ({ DriveScreen: () => null }));
jest.mock('../shareExtension/screens/NotSignedInScreen', () => ({
  NotSignedInScreen: ({ onOpenLogin }: { onOpenLogin: () => void }) => {
    const { Pressable, Text } = jest.requireActual('react-native');
    return (
      <Pressable onPress={onOpenLogin}>
        <Text>{mockOpenLoginLabel}</Text>
      </Pressable>
    );
  },
}));

const sharedPhoto: SharedFile = {
  uri: 'content://media/external/images/media/1',
  mimeType: 'image/jpeg',
  fileName: 'photo.jpg',
  size: PHOTO_SIZE_BYTES,
};

describe('Share screen on Android across signing in and out', () => {
  const originalPlatform = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'android';
    mockIsLoggedIn = false;
    NativeModules.ShareIntentModule = { getSharedFiles: jest.fn().mockResolvedValue(null) };
  });

  afterEach(() => {
    Platform.OS = originalPlatform;
  });

  test('when a signed-out user shares a file, signs in from the share screen and later signs out, then the share screen does not come back', async () => {
    const navigationContainerRef = createNavigationContainerRef<RootStackParamList>();
    const getRouteNames = () => navigationContainerRef.getRootState()?.routes.map((route) => route.name);
    const renderNavigator = () => (
      <NavigationContainer ref={navigationContainerRef}>
        <RootNavigator navigationContainerRef={navigationContainerRef} />
      </NavigationContainer>
    );

    const { rerender } = render(renderNavigator());
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      DeviceEventEmitter.emit('ShareIntentReceived', [sharedPhoto]);
    });
    expect(getRouteNames()).toEqual(['SignIn', 'AndroidShare']);

    await act(async () => {
      fireEvent.press(screen.getByText(mockOpenLoginLabel));
    });
    expect(getRouteNames()).toEqual(['SignIn']);

    mockIsLoggedIn = true;
    await act(async () => {
      rerender(renderNavigator());
    });
    expect(getRouteNames()).toEqual(['TabExplorer', 'AndroidShare']);
    const shareRoute = navigationContainerRef.getRootState()?.routes[1];
    expect(shareRoute?.params).toEqual({ files: [sharedPhoto] });

    await act(async () => {
      navigationContainerRef.goBack();
    });
    mockIsLoggedIn = false;
    await act(async () => {
      rerender(renderNavigator());
    });
    expect(getRouteNames()).toEqual(['SignIn']);
  });
});
