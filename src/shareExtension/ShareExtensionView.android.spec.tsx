import { fireEvent, render, screen } from '@testing-library/react-native';

import { AndroidShareSignInProvider } from './AndroidShareSignInContext';
import ShareExtensionView from './ShareExtensionView.android';
import { SharedFile } from './types';

const mockOpenLoginLabel = 'Open Internxt login';
const PHOTO_SIZE_BYTES = 2048;

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('../services/ErrorService', () => ({ __esModule: true, default: { reportError: jest.fn() } }));
jest.mock('./theme', () => ({ useShareColors: () => ({ surface: '#fff', primary: '#00f' }) }));
jest.mock('./hooks/useShareExtension.android', () => ({
  useShareExtension: () => ({ status: 'unauthenticated', sharedFiles: [] }),
}));
jest.mock('./hooks/useShareUpload', () => ({ useShareUpload: () => ({}) }));
jest.mock('./screens/DriveScreen', () => ({ DriveScreen: () => null }));
jest.mock('./screens/NotSignedInScreen', () => ({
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

describe('Share screen on Android when the user is not signed in', () => {
  test('when the user opens the login from the not signed in share screen, then the share screen is removed before showing the login', () => {
    const navigation = { navigate: jest.fn(), popTo: jest.fn(), goBack: jest.fn() };
    const keepFilesUntilSignIn = jest.fn();
    const route = { params: { files: [sharedPhoto] } };

    render(
      <AndroidShareSignInProvider keepFilesUntilSignIn={keepFilesUntilSignIn}>
        <ShareExtensionView navigation={navigation as never} route={route as never} />
      </AndroidShareSignInProvider>,
    );
    fireEvent.press(screen.getByText(mockOpenLoginLabel));

    expect(keepFilesUntilSignIn).toHaveBeenCalledWith([sharedPhoto]);
    expect(navigation.popTo).toHaveBeenCalledWith('SignIn');
    expect(navigation.navigate).not.toHaveBeenCalled();
  });
});
