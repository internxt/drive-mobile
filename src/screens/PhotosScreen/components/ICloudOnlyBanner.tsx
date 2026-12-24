import { WarningIcon } from 'phosphor-react-native';
import strings from '../../../../assets/lang/strings';
import PhotosBanner from './PhotosBanner';

interface ICloudOnlyBannerProps {
  onManagePress: () => void;
  onDismissPress: () => void;
}

const ICloudOnlyBanner = ({ onManagePress, onDismissPress }: ICloudOnlyBannerProps): JSX.Element => (
  <PhotosBanner
    variant="attention"
    icon={WarningIcon}
    message={strings.screens.photos.iCloudOnly.message}
    actionLabel={strings.screens.photos.iCloudOnly.manageCta}
    onActionPress={onManagePress}
    onDismissPress={onDismissPress}
  />
);

export default ICloudOnlyBanner;
