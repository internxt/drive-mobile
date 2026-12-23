import { StatusBar } from 'expo-status-bar';
import { Keyboard, TouchableWithoutFeedback, View, ViewStyle, useColorScheme } from 'react-native';
import Modal from 'react-native-modal';
import { useCloseOnBackPress } from 'src/hooks/common/useCloseOnBackPress/useCloseOnBackPress';
import useGetColor from '../../../hooks/useColor';
import { cssInterop } from 'nativewind';

export interface CenterModalProps {
  isOpen: boolean;
  backdropPressToClose?: boolean;
  backButtonClose?: boolean;
  onClosed: () => void;
  onOpened?: () => void;
  children?: JSX.Element;
  style?: ViewStyle;
  className?: string;
}

const defaultProps: Partial<CenterModalProps> = {
  backdropPressToClose: true,
  backButtonClose: true,
};

const CenterModal = ({
  isOpen,
  onClosed,
  onOpened,
  children,
  backdropPressToClose = defaultProps.backdropPressToClose,
  backButtonClose = defaultProps.backButtonClose,
  style,
}: CenterModalProps): JSX.Element => {
  const getColor = useGetColor();
  const colorScheme = useColorScheme();
  const isDark = colorScheme === 'dark';

  const handleOnClose = () => {
    Keyboard.dismiss();
    onClosed();
  };

  useCloseOnBackPress(isOpen, handleOnClose, backButtonClose);

  const statusBarStyle = isDark ? 'light' : 'dark';

  return (
    <Modal
      isVisible={isOpen}
      onModalHide={handleOnClose}
      onModalShow={onOpened}
      onBackdropPress={backdropPressToClose ? handleOnClose : undefined}
      style={{ margin: 0, justifyContent: 'flex-start' }}
      animationInTiming={250}
      animationOutTiming={250}
      backdropTransitionInTiming={250}
      backdropTransitionOutTiming={0}
      useNativeDriver
      useNativeDriverForBackdrop
      hideModalContentWhileAnimating={false}
      coverScreen={false}
    >
      <StatusBar style={statusBarStyle} />

      <TouchableWithoutFeedback onPress={backdropPressToClose ? handleOnClose : undefined}>
        <View className="px-5 flex-grow justify-center items-center">
          <TouchableWithoutFeedback>
            <View className="w-full rounded-xl" style={[{ backgroundColor: getColor('bg-surface') }, style]}>
              {children}
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
};

cssInterop(CenterModal, { className: 'style' });

export default CenterModal;
