import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';

import strings from '../../../assets/lang/strings';
import AppScreen from '../../components/AppScreen';
import AppScreenTitle from '../../components/AppScreenTitle';
import AppSwitch from '../../components/AppSwitch';
import AppText from '../../components/AppText';
import SelectAllButton from '../../components/SelectAllButton';
import SettingsGroup from '../../components/SettingsGroup';
import useGetColor from '../../hooks/useColor';
import { useLanguage } from '../../hooks/useLanguage';
import { logger } from '../../services/common';
import {
  BackupAlbum,
  canListAlbums,
  photoBackupAlbums,
  REMAINING_ASSETS_ALBUM_ID,
} from '../../services/photos/PhotoBackupAlbums';
import {
  isPermissionActive,
  photoPermissionService,
  PhotoPermissionStatus,
} from '../../services/photos/photoPermissionService';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { setSelectedAlbumsThunk } from '../../store/slices/photos';
import { SettingsScreenProps } from '../../types/navigation';

const DISABLED_ROW_OPACITY = 0.4;

const resolvePermissionStatus = async (): Promise<PhotoPermissionStatus> => {
  const currentStatus = await photoPermissionService.getStatus();
  return isPermissionActive(currentStatus) ? currentStatus : photoPermissionService.requestPermission();
};

interface FolderRowProps {
  title: string;
  description?: string;
  isSelected: boolean;
  disabled?: boolean;
  onToggle: (isSelected: boolean) => void;
}

const FolderRow = ({ title, description, isSelected, disabled, onToggle }: FolderRowProps) => {
  const getColor = useGetColor();
  return (
    <View className="flex-row items-center px-4 py-3" style={disabled && { opacity: DISABLED_ROW_OPACITY }}>
      <View className="flex-1 mr-3">
        <AppText className="text-lg" numberOfLines={1}>
          {title}
        </AppText>
        {description !== undefined && (
          <AppText className="text-xs mt-0.5" style={{ color: getColor('text-gray-40') }}>
            {description}
          </AppText>
        )}
      </View>
      <AppSwitch
        trackColor={{ false: getColor('text-gray-20'), true: getColor('text-primary') }}
        thumbColor={isSelected ? getColor('text-white') : getColor('text-gray-40')}
        ios_backgroundColor={getColor('text-gray-20')}
        value={isSelected}
        disabled={disabled}
        onValueChange={onToggle}
        accessibilityLabel={title}
      />
    </View>
  );
};

const BackupFoldersScreen = ({ navigation }: SettingsScreenProps<'BackupFolders'>): JSX.Element => {
  const getColor = useGetColor();
  const dispatch = useAppDispatch();
  useLanguage();
  const savedAlbumIds = useAppSelector((state) => state.photos.selectedAlbumIds);

  const [albums, setAlbums] = useState<BackupAlbum[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [permissionStatus, setPermissionStatus] = useState<PhotoPermissionStatus | null>(null);
  const [hasLoadFailed, setHasLoadFailed] = useState(false);
  const [selectedAlbumIds, setSelectedAlbumIds] = useState<string[] | null>(savedAlbumIds);
  const selectedAlbumIdsRef = useRef(selectedAlbumIds);
  selectedAlbumIdsRef.current = selectedAlbumIds;

  const screenTexts = strings.screens.BackupFoldersScreen;
  const isAccessMissing = permissionStatus !== null && !canListAlbums(permissionStatus);
  const accessMessage = permissionStatus === 'limited' ? screenTexts.limitedAccess : screenTexts.fullAccessNeeded;
  const isEveryAlbumSelected = selectedAlbumIds === null;
  const selectedAlbumIdSet = new Set(selectedAlbumIds);
  const selectableAlbumIds = albums.map((album) => album.id);
  const isEveryAlbumSwitchDisabled = isLoading || (hasLoadFailed && isEveryAlbumSelected);
  const areAllAlbumsSelected = selectableAlbumIds.every((albumId) => selectedAlbumIdSet.has(albumId));

  useEffect(() => {
    const loadAlbums = async () => {
      try {
        const currentPermissionStatus = await resolvePermissionStatus();
        setPermissionStatus(currentPermissionStatus);
        if (!canListAlbums(currentPermissionStatus)) {
          return;
        }
        const deviceAlbums = await photoBackupAlbums.getAlbums();
        setAlbums(deviceAlbums);
        if (currentPermissionStatus === 'granted') {
          const deviceAlbumIds = new Set(deviceAlbums.map((album) => album.id));
          setSelectedAlbumIds(
            (currentAlbumIds) => currentAlbumIds?.filter((albumId) => deviceAlbumIds.has(albumId)) ?? null,
          );
        }
      } catch (error) {
        logger.error('[BackupFolders] Could not list the device albums', { error });
        setHasLoadFailed(true);
      } finally {
        setIsLoading(false);
      }
    };
    void loadAlbums();
  }, []);

  useEffect(
    () =>
      navigation.addListener('beforeRemove', () => {
        dispatch(setSelectedAlbumsThunk(selectedAlbumIdsRef.current));
      }),
    [navigation, dispatch],
  );

  const setEveryAlbumSelected = (isSelected: boolean) => {
    setSelectedAlbumIds(isSelected ? null : selectableAlbumIds);
  };

  const setAlbumSelected = (albumId: string, isSelected: boolean) => {
    setSelectedAlbumIds((currentAlbumIds) => {
      const updatedAlbumIds = new Set(currentAlbumIds);
      if (isSelected) {
        updatedAlbumIds.add(albumId);
      } else {
        updatedAlbumIds.delete(albumId);
      }
      return [...updatedAlbumIds];
    });
  };

  const albumItems = albums.map((album) => ({
    key: album.id,
    template: (
      <FolderRow
        title={album.id === REMAINING_ASSETS_ALBUM_ID ? screenTexts.remainingPhotos : (album.title ?? '')}
        description={album.assetCount.toString()}
        isSelected={isEveryAlbumSelected || selectedAlbumIdSet.has(album.id)}
        disabled={isEveryAlbumSelected}
        onToggle={(isSelected) => setAlbumSelected(album.id, isSelected)}
      />
    ),
    onPress: isEveryAlbumSelected ? undefined : () => setAlbumSelected(album.id, !selectedAlbumIdSet.has(album.id)),
  }));

  const renderMessage = (message: string) => (
    <AppText className="mx-4 mb-4" style={{ color: getColor('text-gray-60') }}>
      {message}
    </AppText>
  );

  const renderAlbums = () => {
    if (isLoading) {
      return <ActivityIndicator color={getColor('text-primary')} />;
    }
    if (hasLoadFailed) {
      return renderMessage(screenTexts.loadError);
    }
    return (
      <>
        <View className="h-7 mb-1 px-4 flex-row items-center justify-between">
          <AppText semibold className="text-xs" style={{ color: getColor('text-gray-60') }}>
            {screenTexts.foldersTitle.toUpperCase()}
          </AppText>
          {!isEveryAlbumSelected && selectableAlbumIds.length > 0 && (
            <SelectAllButton
              areAllSelected={areAllAlbumsSelected}
              selectAllLabel={screenTexts.selectAll}
              deselectAllLabel={screenTexts.deselectAll}
              onPress={() => setSelectedAlbumIds(areAllAlbumsSelected ? [] : selectableAlbumIds)}
            />
          )}
        </View>
        <SettingsGroup
          items={albumItems}
          advice={selectedAlbumIds?.length === 0 ? screenTexts.noneSelected : undefined}
        />
      </>
    );
  };

  return (
    <AppScreen safeAreaTop safeAreaColor={getColor('bg-surface')} className="flex-1 bg-gray-5">
      <AppScreenTitle
        text={screenTexts.title}
        containerStyle={{ backgroundColor: getColor('bg-surface') }}
        centerText
        onBackButtonPressed={() => navigation.goBack()}
      />
      <ScrollView className="flex-1" style={{ backgroundColor: getColor('bg-gray-5') }}>
        <View className="px-4 pt-8 pb-10">
          {!isAccessMissing ? (
            <>
              <SettingsGroup
                items={[
                  {
                    key: 'every-album',
                    template: (
                      <FolderRow
                        title={screenTexts.all}
                        isSelected={isEveryAlbumSelected}
                        disabled={isEveryAlbumSwitchDisabled}
                        onToggle={setEveryAlbumSelected}
                      />
                    ),
                    onPress: isEveryAlbumSwitchDisabled
                      ? undefined
                      : () => setEveryAlbumSelected(!isEveryAlbumSelected),
                  },
                ]}
              />
              {renderAlbums()}
            </>
          ) : (
            renderMessage(accessMessage)
          )}
        </View>
      </ScrollView>
    </AppScreen>
  );
};

export default BackupFoldersScreen;
