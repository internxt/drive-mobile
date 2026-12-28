import { WarningIcon } from 'phosphor-react-native';
import strings from '../../../../assets/lang/strings';
import PhotosBanner from './PhotosBanner';

interface BackupDisabledBannerProps {
  onEnablePress?: () => void;
}

const BackupDisabledBanner = ({ onEnablePress }: BackupDisabledBannerProps): JSX.Element => (
  <PhotosBanner
    variant="warning"
    icon={WarningIcon}
    message={strings.screens.photos.backupDisabled.message}
    actionLabel={strings.screens.photos.backupDisabled.enableCta}
    onActionPress={onEnablePress}
  />
);

export default BackupDisabledBanner;
