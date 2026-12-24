import { ImageIcon } from 'phosphor-react-native';
import strings from '../../../../assets/lang/strings';
import PhotosBanner from './PhotosBanner';

interface LimitedAccessBannerProps {
  onSelectMorePress: () => void;
}

const LimitedAccessBanner = ({ onSelectMorePress }: LimitedAccessBannerProps): JSX.Element => (
  <PhotosBanner
    variant="info"
    icon={ImageIcon}
    message={strings.screens.photos.limitedAccess.message}
    actionLabel={strings.screens.photos.limitedAccess.selectMoreCta}
    onActionPress={onSelectMorePress}
  />
);

export default LimitedAccessBanner;
