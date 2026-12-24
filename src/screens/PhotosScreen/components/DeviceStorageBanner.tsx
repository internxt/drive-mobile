import { WarningIcon } from 'phosphor-react-native';
import strings from '../../../../assets/lang/strings';
import PhotosBanner from './PhotosBanner';

interface DeviceStorageBannerProps {
  onDismissPress: () => void;
}

const DeviceStorageBanner = ({ onDismissPress }: DeviceStorageBannerProps): JSX.Element => (
  <PhotosBanner
    variant="attention"
    icon={WarningIcon}
    message={strings.screens.photos.deviceStorageFull.message}
    onDismissPress={onDismissPress}
  />
);

export default DeviceStorageBanner;
