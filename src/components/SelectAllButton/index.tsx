import { TouchableOpacity } from 'react-native';
import useGetColor from '../../hooks/useColor';
import AppText from '../AppText';

const HIT_SLOP = 12;

interface SelectAllButtonProps {
  areAllSelected: boolean;
  selectAllLabel: string;
  deselectAllLabel: string;
  onPress: () => void;
}

/** Text button that selects or deselects a whole list. It keeps the width of its longest label. */
const SelectAllButton = ({
  areAllSelected,
  selectAllLabel,
  deselectAllLabel,
  onPress,
}: SelectAllButtonProps): JSX.Element => {
  const getColor = useGetColor();
  const visibleLabel = areAllSelected ? deselectAllLabel : selectAllLabel;
  const hiddenLabel = areAllSelected ? selectAllLabel : deselectAllLabel;

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={visibleLabel}
      hitSlop={HIT_SLOP}
      onPress={onPress}
      className="items-end"
    >
      <AppText medium numberOfLines={1} className="text-sm" style={{ color: getColor('text-primary') }}>
        {visibleLabel}
      </AppText>
      <AppText
        medium
        numberOfLines={1}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="text-sm h-0 opacity-0"
      >
        {hiddenLabel}
      </AppText>
    </TouchableOpacity>
  );
};

export default SelectAllButton;
