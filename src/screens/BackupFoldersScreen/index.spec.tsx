import { configureStore } from '@reduxjs/toolkit';
import { fireEvent, render } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Provider } from 'react-redux';

import strings from '../../../assets/lang/strings';
import { photoBackupAlbums, REMAINING_ASSETS_ALBUM_ID } from '../../services/photos/PhotoBackupAlbums';
import { photoPermissionService } from '../../services/photos/photoPermissionService';
import { setSelectedAlbumsThunk } from '../../store/slices/photos';
import { SettingsScreenProps } from '../../types/navigation';
import BackupFoldersScreen from './index';

jest.mock('../../services/common', () => ({
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

jest.mock('../../services/photos/photoPermissionService', () => ({
  isPermissionActive: (status: string) => status === 'granted' || status === 'limited',
  photoPermissionService: { getStatus: jest.fn(), requestPermission: jest.fn() },
}));

jest.mock('../../store/slices/photos', () => ({
  setSelectedAlbumsThunk: jest.fn(() => ({ type: 'photos/setSelectedAlbums' })),
}));

jest.mock('../../hooks/useColor', () => ({
  __esModule: true,
  default: () => () => '#000000',
}));

const mockPermissionService = photoPermissionService as jest.Mocked<typeof photoPermissionService>;

const SAFE_AREA_METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};
const screenTexts = strings.screens.BackupFoldersScreen;

const renderBackupFolders = (selectedAlbumIds: string[] | null) => {
  const store = configureStore({
    reducer: { photos: () => ({ selectedAlbumIds }), app: () => ({ language: 'en' }) },
  });
  const addListener = jest.fn();
  const navigation = {
    addListener,
    goBack: jest.fn(),
  } as unknown as SettingsScreenProps<'BackupFolders'>['navigation'];
  const route = { key: 'backup-folders', name: 'BackupFolders' } as SettingsScreenProps<'BackupFolders'>['route'];
  const screen = render(
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <Provider store={store}>
        <BackupFoldersScreen navigation={navigation} route={route} />
      </Provider>
    </SafeAreaProvider>,
  );
  const leaveScreen = () => addListener.mock.calls[0][1]();
  return { screen, leaveScreen };
};

describe('Choosing the folders to back up', () => {
  let platformMock: jest.ReplaceProperty<typeof Platform.OS> | undefined;

  beforeEach(() => {
    jest.clearAllMocks();
    mockPermissionService.getStatus.mockResolvedValue('granted');
    jest.spyOn(photoBackupAlbums, 'getAlbums').mockResolvedValue([
      { id: 'screenshots', title: 'Screenshots', assetCount: 2 },
      { id: REMAINING_ASSETS_ALBUM_ID, title: null, assetCount: 0 },
    ]);
  });

  afterEach(() => {
    platformMock?.restore();
  });

  test('when a selected folder no longer exists, then it leaves the selection', async () => {
    const { screen, leaveScreen } = renderBackupFolders(['screenshots', 'removed-folder']);
    await screen.findByText('Screenshots');

    leaveScreen();

    expect(setSelectedAlbumsThunk).toHaveBeenCalledWith(['screenshots']);
  });

  test('when the only selected folder no longer exists, then it warns that no folder is selected', async () => {
    const { screen } = renderBackupFolders(['removed-folder']);

    expect(await screen.findByText(screenTexts.noneSelected)).toBeTruthy();
  });

  test('when access is limited on Android, then the selected folders that are not listed stay selected', async () => {
    platformMock = jest.replaceProperty(Platform, 'OS', 'android');
    mockPermissionService.getStatus.mockResolvedValue('limited');
    const { screen, leaveScreen } = renderBackupFolders(['screenshots', 'camera']);
    await screen.findByText('Screenshots');

    leaveScreen();

    expect(setSelectedAlbumsThunk).toHaveBeenCalledWith(['screenshots', 'camera']);
  });

  test('when a folder is turned off, then only the other folders stay selected', async () => {
    const { screen, leaveScreen } = renderBackupFolders(['screenshots', REMAINING_ASSETS_ALBUM_ID]);

    fireEvent(await screen.findByRole('switch', { name: 'Screenshots' }), 'valueChange', false);
    leaveScreen();

    expect(setSelectedAlbumsThunk).toHaveBeenCalledWith([REMAINING_ASSETS_ALBUM_ID]);
  });

  test('when every folder is deselected, then no folder is backed up instead of all of them', async () => {
    const { screen, leaveScreen } = renderBackupFolders(null);
    await screen.findByText('Screenshots');

    fireEvent(screen.getByRole('switch', { name: screenTexts.all }), 'valueChange', false);
    fireEvent.press(screen.getByText(screenTexts.deselectAll));
    leaveScreen();

    expect(setSelectedAlbumsThunk).toHaveBeenCalledWith([]);
  });

  test('when every folder is included, then leaving the screen keeps including all of them', async () => {
    const { screen, leaveScreen } = renderBackupFolders(null);
    await screen.findByText('Screenshots');

    leaveScreen();

    expect(setSelectedAlbumsThunk).toHaveBeenCalledWith(null);
  });

  test('when access to the photos is limited, then it explains that every allowed photo is backed up', async () => {
    mockPermissionService.getStatus.mockResolvedValue('limited');
    const { screen, leaveScreen } = renderBackupFolders(['screenshots']);

    expect(await screen.findByText(screenTexts.limitedAccess)).toBeTruthy();
    leaveScreen();

    expect(setSelectedAlbumsThunk).toHaveBeenCalledWith(['screenshots']);
  });
});
