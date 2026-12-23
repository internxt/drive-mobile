import { useEffect } from 'react';
import { BackHandler } from 'react-native';
import { useStableCallback } from 'src/hooks/common/useStableCallback/useStableCallback';

export const useCloseOnBackPress = (isOpen: boolean, onClose: () => void, isCloseEnabled = true) => {
  const handleBackPress = useStableCallback(() => {
    if (isCloseEnabled) {
      onClose();
    }
    return true;
  });

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', handleBackPress);
    return () => subscription.remove();
  }, [isOpen, handleBackPress]);
};
