import { useNavigation } from '@react-navigation/native';
import { useEffect } from 'react';
import { BackHandler } from 'react-native';
import { useStableCallback } from 'src/hooks/common/useStableCallback/useStableCallback';

export const useHardwareBackPress = (handleBackAction: () => void) => {
  const navigation = useNavigation();

  const handleBackPress = useStableCallback(() => {
    if (!navigation.isFocused()) {
      return false;
    }
    handleBackAction();
    return true;
  });

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', handleBackPress);
    return () => subscription.remove();
  }, [handleBackPress]);
};
