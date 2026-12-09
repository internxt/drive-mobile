import { DotsThree, X } from 'phosphor-react-native';
import React from 'react';
import { TouchableOpacity, View } from 'react-native';
import AppText from 'src/components/AppText';
import { INCREASED_TOUCH_AREA } from 'src/styles/global';
import SwipeBackHandler from '../../../components/SwipeBackHandler';
import useGetColor from 'src/hooks/useColor';

export interface DrivePreviewScreenHeaderProps {
  onCloseButtonPress: () => void;
  onActionsButtonPress: () => void;
  title: string;
  subtitle: string;
}
export const DRIVE_PREVIEW_HEADER_HEIGHT = 64;
const TITLE_LINE_HEIGHT = 20;
const SUBTITLE_LINE_HEIGHT = 18;
const SUBTITLE_TOP_SPACING = 2;
export const DrivePreviewScreenHeader: React.FC<DrivePreviewScreenHeaderProps> = (props) => {
  const getColor = useGetColor();
  return (
    <View
      className="border-b border-gray-10 flex flex-row items-center px-4 justify-between"
      style={{ height: DRIVE_PREVIEW_HEADER_HEIGHT }}
    >
      <SwipeBackHandler swipeBack={props.onCloseButtonPress} />
      <TouchableOpacity hitSlop={INCREASED_TOUCH_AREA} onPress={props.onCloseButtonPress}>
        <X size={28} color={getColor('text-gray-100')} />
      </TouchableOpacity>
      <View className="flex-1 px-4">
        <AppText
          ellipsizeMode="middle"
          medium
          numberOfLines={1}
          className="text-center text-gray-100"
          style={{ lineHeight: TITLE_LINE_HEIGHT }}
        >
          {props.title}
        </AppText>
        <AppText
          className="text-center text-sm text-gray-60"
          style={{ lineHeight: SUBTITLE_LINE_HEIGHT, marginTop: SUBTITLE_TOP_SPACING }}
        >
          {props.subtitle}
        </AppText>
      </View>
      <TouchableOpacity hitSlop={INCREASED_TOUCH_AREA} onPress={props.onActionsButtonPress}>
        <DotsThree size={28} color={getColor('text-gray-100')} />
      </TouchableOpacity>
    </View>
  );
};
