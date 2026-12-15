import { StyleProp, TouchableWithoutFeedback, useColorScheme, View, ViewStyle } from 'react-native';
import Modal from 'react-native-modal';

import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCloseOnBackPress } from 'src/hooks/common/useCloseOnBackPress/useCloseOnBackPress';
import { INCREASED_TOUCH_AREA } from 'src/styles/global';
import useGetColor from '../../../hooks/useColor';
import { cssInterop } from 'nativewind';

export interface BottomModalProps {
  isOpen: boolean;
  onClosed: () => void;
  header?: JSX.Element;
  children?: JSX.Element | JSX.Element[];
  style?: StyleProp<ViewStyle>;
  className?: string;
  modalStyle?: StyleProp<ViewStyle>;
  containerStyle?: StyleProp<ViewStyle>;
  containerClassName?: string;
  headerStyle?: StyleProp<ViewStyle>;
  safeAreaColor?: string;
  height?: number;
  topDecoration?: boolean;
  backdropPressToClose?: boolean;
  backButtonClose?: boolean;
  ignoreSafeAreaBottom?: boolean;
  ignoreSafeAreaTop?: boolean;
  animationDuration?: number;
}

const BottomModal = (props: BottomModalProps): JSX.Element => {
  const getColor = useGetColor();
  const colorScheme = useColorScheme();
  const isDark = colorScheme === 'dark';
  const safeAreaInsets = useSafeAreaInsets();
  const safeAreaColor = props.safeAreaColor || getColor('bg-surface');

  const statusBarStyle = isDark ? 'light' : 'dark';

  useCloseOnBackPress(props.isOpen, props.onClosed, props.backButtonClose ?? true);

  return (
    <Modal
      isVisible={props.isOpen}
      onModalHide={props.onClosed}
      onBackdropPress={(props.backdropPressToClose ?? true) ? props.onClosed : undefined}
      style={[{ margin: 0, justifyContent: 'flex-start' }, props.modalStyle]}
      animationIn="slideInUp"
      animationOut="slideOutDown"
      animationInTiming={props.animationDuration || 250}
      animationOutTiming={props.animationDuration || 250}
      backdropTransitionInTiming={props.animationDuration || 250}
      backdropTransitionOutTiming={0}
      useNativeDriver
      useNativeDriverForBackdrop
      hideModalContentWhileAnimating
      coverScreen={false}
    >
      <View className="h-full bg-transparent" style={{ paddingTop: props.ignoreSafeAreaTop ? 0 : safeAreaInsets.top }}>
        <StatusBar style={statusBarStyle} />

        <TouchableWithoutFeedback hitSlop={INCREASED_TOUCH_AREA} onPress={props.onClosed}>
          <View className="flex-grow">
            <View className="flex-grow" />
            <TouchableWithoutFeedback>
              <View className="rounded-t-xl" style={[{ backgroundColor: getColor('bg-surface') }, props.style]}>
                {props.topDecoration && (
                  <View className="py-4 items-center">
                    <View className="rounded-full h-1 w-14" style={{ backgroundColor: getColor('bg-gray-10') }} />
                  </View>
                )}
                {props.header && (
                  <View
                    className="flex-row px-5 py-6 items-center justify-between overflow-hidden rounded-t-xl"
                    style={props.headerStyle}
                  >
                    <View className="flex-1">{props.header}</View>
                  </View>
                )}

                <View style={props.containerStyle}>{props.children}</View>
                <View
                  style={{
                    backgroundColor: safeAreaColor,
                    height: props.ignoreSafeAreaBottom ? 0 : safeAreaInsets.bottom,
                  }}
                ></View>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </View>
    </Modal>
  );
};

cssInterop(BottomModal, { className: 'style', containerClassName: 'containerStyle' });

export default BottomModal;
