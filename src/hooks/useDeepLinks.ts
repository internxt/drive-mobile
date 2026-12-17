import { NavigationContainerRef } from '@react-navigation/native';
import * as Linking from 'expo-linking';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { LARGE_SHARE_DEEP_LINK } from 'src/navigation/AppLinks';
import { handleLargeShareDeepLink } from 'src/shareExtension/hooks/useIosPendingShareHandoff';
import { useAppDispatch } from 'src/store/hooks';
import { driveActions } from 'src/store/slices/drive';
import { RootStackParamList } from 'src/types/navigation';

export const useDeepLinks = (
  navigationContainerRef: NavigationContainerRef<RootStackParamList> | undefined,
  isLoggedIn: boolean | null,
) => {
  const dispatch = useAppDispatch();

  const isLoggedInRef = useRef(isLoggedIn);
  useEffect(() => {
    isLoggedInRef.current = isLoggedIn;
  }, [isLoggedIn]);

  useEffect(() => {
    const onAppLinkOpened = async (event: Linking.EventType) => {
      if (Platform.OS === 'ios' && event.url.includes(LARGE_SHARE_DEEP_LINK)) {
        await handleLargeShareDeepLink(navigationContainerRef, isLoggedInRef.current, event.url);
        return;
      }

      if (event.url) {
        const regex = /inxt:\/\//g;
        if (event.url.match(/inxt:\/\/.*:\/*/g)) {
          const finalUri = event.url.replace(regex, '');
          dispatch(driveActions.setUri(finalUri));
        }
      }
    };

    const subscription = Linking.addEventListener('url', onAppLinkOpened);
    return () => subscription.remove();
  }, []);
};
