import { PencilSimpleIcon, PlusIcon } from 'phosphor-react-native';
import { useEffect } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import Animated, {
  FadeIn,
  FadeOut,
  LinearTransition,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  ZoomIn,
  ZoomOut,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import strings from '../../../assets/lang/strings';
import useGetColor from '../../hooks/useColor';
import { useLanguage } from '../../hooks/useLanguage';
import globalStyle from '../../styles/global';
import {
  FLOATING_BUTTON_BOTTOM,
  FLOATING_BUTTON_MARGIN,
  FLOATING_BUTTON_RAISE_OVER_NOTICE,
  FLOATING_BUTTON_SIZE,
} from './floatingButtonLayout';

const PLUS_ICON_SIZE = 26;
const PENCIL_ICON_SIZE = 24;
const LABEL_LEFT_PADDING = 20;
const MENU_OPEN_ROTATION_DEGREES = 45;
const ROTATION_DURATION = 150;
const RESIZE_DURATION = 300;
const RAISE_DURATION = 250;
const ICON_SWAP_DURATION = 200;
const LABEL_FADE_DURATION = 150;
const HIDE_FADE_DURATION = 150;
const PRESSED_SCALE = 0.94;
const SHADOW = '0px 6px 20px rgba(0, 102, 255, 0.38), 0px 2px 6px rgba(0, 0, 0, 0.12)';
const LABEL_FONT_SIZE = 16;
const LABEL_LINE_HEIGHT = 24;

export type FloatingActionButtonMode = 'upload' | 'compose';

interface FloatingActionButtonProps {
  mode: FloatingActionButtonMode;
  isLabelShown: boolean;
  isMenuOpen: boolean;
  isRaised: boolean;
  isHidden: boolean;
  onPress: () => void;
}

const FloatingActionButton = ({
  mode,
  isLabelShown,
  isMenuOpen,
  isRaised,
  isHidden,
  onPress,
}: FloatingActionButtonProps): JSX.Element => {
  const getColor = useGetColor();
  const safeAreaInsets = useSafeAreaInsets();
  const isReducedMotion = useReducedMotion();
  useLanguage();

  const plusRotation = useSharedValue(0);

  useEffect(() => {
    plusRotation.value = withTiming(isMenuOpen ? MENU_OPEN_ROTATION_DEGREES : 0, { duration: ROTATION_DURATION });
  }, [isMenuOpen, plusRotation]);

  const plusIconStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${plusRotation.value}deg` }] }));

  const raiseOffset = useSharedValue(0);

  useEffect(() => {
    raiseOffset.value = withTiming(isRaised ? -FLOATING_BUTTON_RAISE_OVER_NOTICE : 0, { duration: RAISE_DURATION });
  }, [isRaised, raiseOffset]);

  const raiseStyle = useAnimatedStyle(() => ({ transform: [{ translateY: raiseOffset.value }] }));

  const visibility = useSharedValue(isHidden ? 0 : 1);

  useEffect(() => {
    visibility.value = withTiming(isHidden ? 0 : 1, { duration: HIDE_FADE_DURATION });
  }, [isHidden, visibility]);

  const visibilityStyle = useAnimatedStyle(() => ({ opacity: visibility.value }));

  const isComposeMode = mode === 'compose';
  const uploadAccessibilityLabel = isMenuOpen
    ? strings.components.floatingActionButton.closeUploadMenu
    : strings.components.floatingActionButton.openUploadMenu;

  return (
    <Animated.View
      layout={isReducedMotion ? undefined : LinearTransition.duration(RESIZE_DURATION)}
      pointerEvents={isHidden ? 'none' : 'auto'}
      accessibilityElementsHidden={isHidden}
      importantForAccessibility={isHidden ? 'no-hide-descendants' : 'auto'}
      style={[
        styles.container,
        {
          backgroundColor: getColor('text-primary'),
          boxShadow: SHADOW,
          bottom: FLOATING_BUTTON_BOTTOM + safeAreaInsets.bottom,
        },
        raiseStyle,
        visibilityStyle,
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={isComposeMode ? strings.components.floatingActionButton.compose : uploadAccessibilityLabel}
        accessibilityState={isComposeMode ? {} : { expanded: isMenuOpen }}
        disabled={isHidden}
        onPress={onPress}
        cssInterop={false}
        style={({ pressed }) => [styles.content, { transform: [{ scale: pressed ? PRESSED_SCALE : 1 }] }]}
      >
        {isComposeMode && isLabelShown && (
          <Animated.Text
            entering={FadeIn.duration(LABEL_FADE_DURATION).delay(RESIZE_DURATION)}
            exiting={FadeOut.duration(LABEL_FADE_DURATION)}
            numberOfLines={1}
            style={[
              styles.label,
              globalStyle.fontWeight.semibold,
              { color: getColor('text-white'), paddingLeft: LABEL_LEFT_PADDING },
            ]}
          >
            {strings.components.floatingActionButton.compose}
          </Animated.Text>
        )}
        <Animated.View
          layout={isReducedMotion ? undefined : LinearTransition.duration(RESIZE_DURATION)}
          style={styles.iconSlot}
        >
          {isComposeMode ? (
            <Animated.View
              key="compose"
              entering={ZoomIn.duration(ICON_SWAP_DURATION)}
              exiting={ZoomOut.duration(ICON_SWAP_DURATION)}
            >
              <PencilSimpleIcon color={getColor('text-white')} size={PENCIL_ICON_SIZE} weight="bold" />
            </Animated.View>
          ) : (
            <Animated.View
              key="upload"
              entering={ZoomIn.duration(ICON_SWAP_DURATION)}
              exiting={ZoomOut.duration(ICON_SWAP_DURATION)}
            >
              <Animated.View style={plusIconStyle}>
                <PlusIcon color={getColor('text-white')} size={PLUS_ICON_SIZE} weight="bold" />
              </Animated.View>
            </Animated.View>
          )}
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  label: {
    fontSize: LABEL_FONT_SIZE,
    lineHeight: LABEL_LINE_HEIGHT,
  },
  container: {
    position: 'absolute',
    right: FLOATING_BUTTON_MARGIN,
    height: FLOATING_BUTTON_SIZE,
    minWidth: FLOATING_BUTTON_SIZE,
    borderRadius: FLOATING_BUTTON_SIZE / 2,
    overflow: 'hidden',
  },
  iconSlot: {
    alignItems: 'center',
    justifyContent: 'center',
    width: FLOATING_BUTTON_SIZE,
    height: FLOATING_BUTTON_SIZE,
  },
});

export default FloatingActionButton;
