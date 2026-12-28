import { IconProps, XIcon } from 'phosphor-react-native';
import { ComponentType } from 'react';
import { TouchableOpacity, View } from 'react-native';
import AppText from 'src/components/AppText';
import useGetColor from 'src/hooks/useColor';
import strings from '../../../../assets/lang/strings';

const ICON_SIZE = 16;
const DISMISS_ICON_SIZE = 20;
const TEXT_LINE_HEIGHT = 14.4;
const DISMISS_HIT_SLOP = { top: 12, bottom: 12, left: 12, right: 12 };

const VARIANT_STYLES = {
  warning: {
    background: 'bg-yellow-10',
    icon: 'text-yellow-text',
    text: 'text-yellow-text',
    alignment: 'flex-start',
    isActionBold: false,
  },
  info: {
    background: 'bg-primary-10',
    icon: 'text-primary',
    text: 'text-primary-dark',
    alignment: 'flex-start',
    isActionBold: false,
  },
  attention: {
    background: 'bg-yellow-10',
    icon: 'text-yellow',
    text: 'text-yellow-text',
    alignment: 'center',
    isActionBold: true,
  },
} as const;

interface PhotosBannerProps {
  variant: keyof typeof VARIANT_STYLES;
  icon: ComponentType<IconProps>;
  message: string;
  actionLabel?: string;
  onActionPress?: () => void;
  onDismissPress?: () => void;
}

const PhotosBanner = ({
  variant,
  icon: Icon,
  message,
  actionLabel,
  onActionPress,
  onDismissPress,
}: PhotosBannerProps): JSX.Element => {
  const getColor = useGetColor();
  const variantStyle = VARIANT_STYLES[variant];
  const textStyle = { color: getColor(variantStyle.text), lineHeight: TEXT_LINE_HEIGHT };

  return (
    <View
      className="flex-row px-4 py-3"
      style={{
        gap: 8,
        alignItems: variantStyle.alignment,
        backgroundColor: getColor(variantStyle.background),
      }}
    >
      <Icon size={ICON_SIZE} color={getColor(variantStyle.icon)} weight="fill" />
      <TouchableOpacity
        onPress={onActionPress}
        disabled={!onActionPress}
        className="flex-1"
        activeOpacity={0.7}
        accessibilityRole={onActionPress ? 'button' : undefined}
      >
        <AppText className="text-xs" style={textStyle}>
          {message}
          {actionLabel && (
            <AppText medium semibold={variantStyle.isActionBold} className="text-xs" style={textStyle}>
              {actionLabel}
            </AppText>
          )}
        </AppText>
      </TouchableOpacity>
      {onDismissPress && (
        <TouchableOpacity
          onPress={onDismissPress}
          hitSlop={DISMISS_HIT_SLOP}
          accessibilityRole="button"
          accessibilityLabel={strings.buttons.close}
        >
          <XIcon size={DISMISS_ICON_SIZE} color={getColor('text-gray-60')} />
        </TouchableOpacity>
      )}
    </View>
  );
};

export default PhotosBanner;
