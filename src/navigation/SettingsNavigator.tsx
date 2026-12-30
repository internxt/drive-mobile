import appService from '@internxt-mobile/services/AppService';
import { SettingsStackParamList } from '@internxt-mobile/types/navigation';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import AccountScreen from 'src/screens/AccountScreen';
import BackupFoldersScreen from 'src/screens/BackupFoldersScreen';
import SecurityScreen from 'src/screens/SecurityScreen';
import SettingsScreen from 'src/screens/SettingsScreen';
import StorageScreen from 'src/screens/StorageScreen';

// On dev mode, sets the initial route for this navigator so you don't need to navigate on every reload
const LAUNCH_ON_ROUTE_ON_DEV_MODE: string | undefined = appService.isDevMode ? undefined : undefined;
const SettingsStack = createNativeStackNavigator<SettingsStackParamList>();
export const SettingsNavigator = () => {
  return (
    <SettingsStack.Navigator
      initialRouteName={LAUNCH_ON_ROUTE_ON_DEV_MODE || 'SettingsHome'}
      screenOptions={{ headerShown: false }}
    >
      <SettingsStack.Screen name="SettingsHome" component={SettingsScreen} />
      <SettingsStack.Screen name="Account" component={AccountScreen} />
      <SettingsStack.Screen name="Security" component={SecurityScreen} />
      <SettingsStack.Screen name="Storage" component={StorageScreen} />
      <SettingsStack.Screen name="BackupFolders" component={BackupFoldersScreen} />
    </SettingsStack.Navigator>
  );
};
