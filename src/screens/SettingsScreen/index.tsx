import {
  BugIcon,
  CaretRightIcon,
  FileTextIcon,
  FolderSimpleIcon,
  MoonIcon,
  QuestionIcon,
  ShieldIcon,
  TranslateIcon,
  TrashIcon,
} from 'phosphor-react-native';
import { useRef, useState } from 'react';
import { Linking, Platform, ScrollView, View } from 'react-native';
import AppSwitch from '../../components/AppSwitch';
import EnableBackupBottomSheet from '../PhotosScreen/EnableBackupBottomSheet';

import { storageSelectors } from 'src/store/slices/storage';
import { Language } from 'src/types';
import strings from '../../../assets/lang/strings';
import AppScreen from '../../components/AppScreen';
import AppScreenTitle from '../../components/AppScreenTitle';
import AppText from '../../components/AppText';
import AppVersionWidget from '../../components/AppVersionWidget';
import SettingsGroup from '../../components/SettingsGroup';
import UserProfilePicture from '../../components/UserProfilePicture';
import useGetColor from '../../hooks/useColor';
import { useLanguage } from '../../hooks/useLanguage';
import { useProfileAvatar } from '../../hooks/useProfileAvatar';
import { useScreenProtection } from '../../hooks/useScreenProtection';
import appService from '../../services/AppService';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { authSelectors } from '../../store/slices/auth';
import { disableBackupThunk, setICloudDownloadEnabledThunk, setNetworkConditionThunk } from '../../store/slices/photos';
import { hasPhotosFeatureAccess } from '../../store/slices/photos/selectors';
import { uiActions } from '../../store/slices/ui';
import { SettingsScreenProps } from '../../types/navigation';

import { logger } from '@internxt-mobile/services/common';
import { fs } from '@internxt-mobile/services/FileSystemService';
import { notifications } from '@internxt-mobile/services/NotificationsService';

import { useTheme } from '@internxt-mobile/contexts/Theme';

function SettingsScreen({ navigation }: SettingsScreenProps<'SettingsHome'>): JSX.Element {
  const [gettingLogs, setGettingLogs] = useState(false);
  const [isBackupSheetOpen, setIsBackupSheetOpen] = useState(false);
  const getColor = useGetColor();
  const dispatch = useAppDispatch();
  const scrollViewRef = useRef<ScrollView | null>(null);
  const { theme, setTheme } = useTheme();
  const isDarkMode = theme === 'dark';

  const { isEnabled: isScreenProtectionEnabled, setScreenProtection } = useScreenProtection();
  useLanguage();

  const photosEnabled = useAppSelector((state) => state.photos.enabled);
  const hasPhotosAccess = useAppSelector(hasPhotosFeatureAccess);
  const networkCondition = useAppSelector((state) => state.photos.networkCondition);
  const isICloudDownloadEnabled = useAppSelector((state) => state.photos.isICloudDownloadEnabled);
  const usagePercent = useAppSelector(storageSelectors.usagePercent);
  const profileAvatar = useProfileAvatar();
  const userFullName = useAppSelector(authSelectors.userFullName);

  const handleDarkModeToggle = async (value: boolean) => {
    const newTheme = value ? 'dark' : 'light';
    await setTheme(newTheme);
  };

  const handleScreenProtection = async (value: boolean) => {
    await setScreenProtection(value);
  };

  const handlePhotosBackupToggle = () => {
    if (photosEnabled) {
      dispatch(disableBackupThunk());
    } else {
      setIsBackupSheetOpen(true);
    }
  };

  const handlePhotosMobileDataToggle = () => {
    dispatch(setNetworkConditionThunk(networkCondition === 'wifi-and-data' ? 'wifi-only' : 'wifi-and-data'));
  };

  const handleICloudDownloadToggle = (isEnabled: boolean) => {
    dispatch(setICloudDownloadEnabledThunk(isEnabled));
  };

  const onAccountPressed = () => {
    navigation.navigate('Account');
  };
  const onSignOutPressed = () => {
    dispatch(uiActions.setIsSignOutModalOpen(true));
  };
  const onStoragePressed = () => {
    navigation.navigate('Storage');
  };

  const onTrashPressed = () => {
    navigation.navigate('Trash');
  };

  const onLanguagePressed = () => {
    dispatch(uiActions.setIsLanguageModalOpen(true));
  };
  const onSupportPressed = () => {
    Linking.openURL('mailto:hello@internxt.com');
  };
  const onMoreInfoPressed = () => {
    Linking.openURL('https://help.internxt.com');
  };
  const onTermsAndConditionsPressed = () => {
    Linking.openURL(appService.urls.termsAndConditions);
  };
  const onDebugPressed = () => {
    navigation.push('Debug');
  };

  const onShareLogsPressed = async () => {
    try {
      setGettingLogs(true);
      const exists = await fs.fileExistsAndIsNotEmpty(fs.getRuntimeLogsPath());

      if (Platform.OS === 'ios') {
        await fs.shareFile({
          title: 'Internxt Runtime logs',
          fileUri: fs.getRuntimeLogsPath(),
          saveToiOSFiles: true,
        });
      }

      if (Platform.OS === 'android' && exists) {
        await fs.moveToAndroidDownloads(fs.getRuntimeLogsPath());
      }

      notifications.success(strings.messages.logFileMovedToDownloads);
    } catch (error) {
      logger.error(`Failed to save logs: ${error}`);
      notifications.error(strings.errors.generic.title);
    } finally {
      setGettingLogs(false);
    }
  };

  return (
    <>
      {appService.isPhotosEnabled && (
        <EnableBackupBottomSheet
          isOpen={isBackupSheetOpen}
          onClose={() => setIsBackupSheetOpen(false)}
          onSuccess={() => navigation.navigate('Photos')}
        />
      )}
      <AppScreen
        safeAreaTop
        safeAreaColor={getColor('bg-surface')}
        backgroundColor={getColor('bg-gray-5')}
        className="flex-1"
        style={{ backgroundColor: getColor('bg-gray-5') }}
      >
        <AppScreenTitle
          text={strings.screens.SettingsScreen.title}
          containerStyle={{ backgroundColor: getColor('bg-surface') }}
          showBackButton={navigation.canGoBack()}
          compactBackButton
          onBackButtonPressed={() => navigation.goBack()}
          rightSlot={
            <View className="flex-grow items-end justify-center">
              <AppVersionWidget />
            </View>
          }
        />
        <ScrollView ref={scrollViewRef}>
          <View className="px-4 pt-8  flex-1" style={{ backgroundColor: getColor('bg-gray-5') }}>
            {/* ACCOUNT */}
            <SettingsGroup
              className="mb-2"
              title={strings.screens.SettingsScreen.account.title}
              items={[
                {
                  key: 'account',
                  template: (
                    <View className="flex-row items-center p-4">
                      <UserProfilePicture uri={profileAvatar} size={56} />

                      <View className="flex-grow flex-1 ml-3">
                        <AppText numberOfLines={1} medium className="text-xl">
                          {userFullName}
                        </AppText>
                        <AppText numberOfLines={1} style={{ color: getColor('text-gray-40') }}>
                          {strings.screens.SettingsScreen.account.adviceNoBilling}
                        </AppText>
                      </View>

                      <View className="items-end">
                        <CaretRightIcon color={getColor('text-gray-40')} size={20} />
                      </View>
                    </View>
                  ),
                  onPress: onAccountPressed,
                },
              ]}
            />

            {/* SIGN OUT */}
            <SettingsGroup
              items={[
                {
                  key: 'sign-out',
                  template: (
                    <View className="px-4 py-3">
                      <AppText className="text-center text-lg" style={{ color: getColor('text-red') }}>
                        {strings.buttons.signOut}
                      </AppText>
                    </View>
                  ),
                  onPress: onSignOutPressed,
                },
              ]}
            />

            {/* GENERAL */}
            <SettingsGroup
              title={strings.screens.SettingsScreen.general}
              items={[
                {
                  key: 'storage',
                  template: (
                    <View className="flex-row items-center px-4 py-3">
                      <View className="mr-3">
                        <FolderSimpleIcon size={24} color={getColor('text-primary')} />
                      </View>
                      <View className="flex-grow justify-center">
                        <AppText className="text-lg">{strings.screens.SettingsScreen.storage}</AppText>
                      </View>
                      <View className="flex-row items-center">
                        {Number(usagePercent) ? (
                          <AppText className="mr-2.5" style={{ color: getColor('text-gray-40') }}>
                            {strings.formatString(strings.generic.usagePercent, usagePercent)}
                          </AppText>
                        ) : null}
                        <CaretRightIcon color={getColor('text-gray-40')} size={20} />
                      </View>
                    </View>
                  ),
                  onPress: onStoragePressed,
                },
                {
                  key: 'trash',
                  template: (
                    <View className="flex-row items-center  px-4 py-3">
                      <View className="mr-3">
                        <TrashIcon size={24} color={getColor('text-primary')} />
                      </View>
                      <View className="flex-grow justify-center">
                        <AppText className="text-lg">{strings.screens.SettingsScreen.trash}</AppText>
                      </View>
                      <View className="flex-row items-center">
                        {/* Disabled until we can get the Trash size */}
                        {/* <AppText className="text-gray-40 mr-2.5">{prettysize(0)}</AppText> */}
                        <CaretRightIcon color={getColor('text-gray-40')} size={20} />
                      </View>
                    </View>
                  ),
                  onPress: onTrashPressed,
                },
                {
                  key: 'language',
                  template: (
                    <View className="flex-row items-center  px-4 py-3">
                      <View className="mr-3">
                        <TranslateIcon size={24} color={getColor('text-primary')} />
                      </View>
                      <View className="flex-grow justify-center">
                        <AppText className="text-lg">{strings.screens.SettingsScreen.language}</AppText>
                      </View>
                      <View className="flex-row items-center">
                        <AppText className="mr-2.5" style={{ color: getColor('text-gray-40') }}>
                          {strings.languages[strings.getLanguage() as Language]}
                        </AppText>
                        <CaretRightIcon color={getColor('text-gray-40')} size={20} />
                      </View>
                    </View>
                  ),
                  onPress: onLanguagePressed,
                },
                {
                  key: 'dark-mode',
                  template: (
                    <View className="flex-row items-center px-4 py-3">
                      <View className="mr-3">
                        <MoonIcon size={24} color={getColor('text-primary')} />
                      </View>
                      <View className="flex-grow justify-center">
                        <AppText className="text-lg">{strings.screens.SettingsScreen.darkMode}</AppText>
                        <AppText className="text-sm" style={{ color: getColor('text-gray-40') }}>
                          {strings.screens.SettingsScreen.darkModeDescription}
                        </AppText>
                      </View>
                      <View className="flex-row items-center">
                        <AppSwitch
                          trackColor={{
                            false: getColor('text-gray-20'),
                            true: getColor('text-primary'),
                          }}
                          thumbColor={isDarkMode ? getColor('text-white') : getColor('text-gray-40')}
                          ios_backgroundColor={getColor('text-gray-20')}
                          onValueChange={handleDarkModeToggle}
                          value={isDarkMode}
                        />
                      </View>
                    </View>
                  ),
                  onPress: undefined,
                },
                {
                  key: 'screen-protection',
                  template: (
                    <View className="flex-row items-center px-4 py-3">
                      <View className="mr-3">
                        <ShieldIcon size={24} color={getColor('text-primary')} />
                      </View>
                      <View className="flex-grow justify-center">
                        <AppText className="text-lg">{strings.screens.SettingsScreen.screenProtection}</AppText>
                        <AppText className="text-sm" style={{ color: getColor('text-gray-40') }}>
                          {strings.screens.SettingsScreen.screenProtectionDescription}
                        </AppText>
                      </View>
                      <View className="flex-row items-center">
                        <AppSwitch
                          trackColor={{
                            false: getColor('text-gray-20'),
                            true: getColor('text-primary'),
                          }}
                          thumbColor={isDarkMode ? getColor('text-white') : getColor('text-gray-40')}
                          ios_backgroundColor={getColor('text-gray-20')}
                          onValueChange={handleScreenProtection}
                          value={isScreenProtectionEnabled}
                        />
                      </View>
                    </View>
                  ),
                  onPress: undefined,
                },
              ]}
            />

            {/* PHOTOS */}
            {appService.isPhotosEnabled && (
              <SettingsGroup
                title={strings.screens.SettingsScreen.photos.sectionTitle}
                items={[
                  {
                    key: 'photos-backup',
                    template: (
                      <View className="flex-row items-center px-4 py-3">
                        <View className="flex-1 mr-3">
                          <AppText className="text-lg">{strings.screens.SettingsScreen.photos.backupTitle}</AppText>
                          <AppText className="text-xs mt-0.5" style={{ color: getColor('text-gray-40') }}>
                            {strings.screens.SettingsScreen.photos.backupDescription}
                          </AppText>
                        </View>
                        <AppSwitch
                          trackColor={{
                            false: getColor('text-gray-20'),
                            true: getColor('text-primary'),
                          }}
                          thumbColor={
                            photosEnabled || isBackupSheetOpen ? getColor('text-white') : getColor('text-gray-40')
                          }
                          ios_backgroundColor={getColor('text-gray-20')}
                          value={photosEnabled || isBackupSheetOpen}
                          onValueChange={handlePhotosBackupToggle}
                          disabled={!hasPhotosAccess && !photosEnabled}
                          accessibilityLabel={strings.screens.SettingsScreen.photos.backupTitle}
                        />
                      </View>
                    ),
                    onPress: undefined,
                  },
                  {
                    key: 'photos-mobile-data',
                    template: (
                      <View className="flex-row items-center px-4 py-3" style={!photosEnabled && { opacity: 0.4 }}>
                        <View className="flex-1 mr-3">
                          <AppText className="text-lg">{strings.screens.SettingsScreen.photos.mobileDataTitle}</AppText>
                          <AppText className="text-xs mt-0.5" style={{ color: getColor('text-gray-40') }}>
                            {strings.screens.SettingsScreen.photos.mobileDataDescription}
                          </AppText>
                        </View>
                        <AppSwitch
                          trackColor={{
                            false: getColor('text-gray-20'),
                            true: getColor('text-primary'),
                          }}
                          thumbColor={
                            networkCondition === 'wifi-and-data' ? getColor('text-white') : getColor('text-gray-40')
                          }
                          ios_backgroundColor={getColor('text-gray-20')}
                          value={networkCondition === 'wifi-and-data'}
                          disabled={!photosEnabled}
                          onValueChange={handlePhotosMobileDataToggle}
                        />
                      </View>
                    ),
                    onPress: undefined,
                  },
                  ...(Platform.OS === 'ios'
                    ? [
                        {
                          key: 'photos-icloud-download',
                          template: (
                            <View
                              className="flex-row items-center px-4 py-3"
                              style={!photosEnabled && { opacity: 0.4 }}
                            >
                              <View className="flex-1 mr-3">
                                <AppText className="text-lg">
                                  {strings.screens.SettingsScreen.photos.iCloudDownloadTitle}
                                </AppText>
                                <AppText className="text-xs mt-0.5" style={{ color: getColor('text-gray-40') }}>
                                  {strings.screens.SettingsScreen.photos.iCloudDownloadDescription}
                                </AppText>
                              </View>
                              <AppSwitch
                                trackColor={{
                                  false: getColor('text-gray-20'),
                                  true: getColor('text-primary'),
                                }}
                                thumbColor={isICloudDownloadEnabled ? getColor('text-white') : getColor('text-gray-40')}
                                ios_backgroundColor={getColor('text-gray-20')}
                                value={isICloudDownloadEnabled}
                                disabled={!photosEnabled}
                                onValueChange={handleICloudDownloadToggle}
                                accessibilityLabel={strings.screens.SettingsScreen.photos.iCloudDownloadTitle}
                              />
                            </View>
                          ),
                          onPress: undefined,
                        },
                      ]
                    : []),
                ]}
              />
            )}

            {/* INFORMATION */}
            <SettingsGroup
              title={strings.screens.SettingsScreen.information}
              items={[
                {
                  key: 'support',
                  template: (
                    <View className="flex-row items-center px-4 py-3">
                      <View className="mr-3">
                        <QuestionIcon size={24} color={getColor('text-primary')} />
                      </View>
                      <View className="flex-grow justify-center">
                        <AppText className="text-lg">{strings.screens.SettingsScreen.support}</AppText>
                      </View>
                      <View className="justify-center">
                        <CaretRightIcon color={getColor('text-gray-40')} size={20} />
                      </View>
                    </View>
                  ),
                  onPress: onSupportPressed,
                },
                {
                  key: 'share-logs',
                  loading: gettingLogs,
                  template: (
                    <View className="flex-row items-center px-4 py-3">
                      <View className="mr-3">
                        <FileTextIcon size={24} color={getColor('text-primary')} />
                      </View>
                      <View className="flex-grow justify-center">
                        <AppText className="text-lg">{strings.screens.SettingsScreen.saveLogs}</AppText>
                      </View>
                      <View className="justify-center">
                        <CaretRightIcon color={getColor('text-gray-40')} size={20} />
                      </View>
                    </View>
                  ),
                  onPress: onShareLogsPressed,
                },
              ]}
            />

            {/* DEBUG */}
            {appService.isDevMode && (
              <SettingsGroup
                title={strings.screens.SettingsScreen.debug}
                items={[
                  {
                    key: 'debug',
                    template: (
                      <View className="flex-row items-center px-4 py-3">
                        <View className="mr-3">
                          <BugIcon size={24} color={getColor('text-primary')} />
                        </View>
                        <View className="flex-grow justify-center">
                          <AppText className="text-lg">{strings.screens.DebugScreen.title}</AppText>
                        </View>
                        <View className="justify-center">
                          <CaretRightIcon color={getColor('text-gray-40')} size={20} />
                        </View>
                      </View>
                    ),
                    onPress: onDebugPressed,
                  },
                ]}
              />
            )}
          </View>
        </ScrollView>
      </AppScreen>
    </>
  );
}

export default SettingsScreen;
