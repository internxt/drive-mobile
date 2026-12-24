import { fireEvent, render, screen } from '@testing-library/react-native';
import strings from 'assets/lang/strings';
import DeviceStorageBanner from './DeviceStorageBanner';

jest.mock('src/hooks/useColor', () => ({ __esModule: true, default: () => () => 'black' }));

describe('banner about a device without space for iCloud downloads', () => {
  test('when the user taps the close button, then the banner is closed', () => {
    const onDismissPress = jest.fn();
    render(<DeviceStorageBanner onDismissPress={onDismissPress} />);

    expect(screen.getByText(strings.screens.photos.deviceStorageFull.message)).toBeTruthy();
    fireEvent.press(screen.getByLabelText(strings.buttons.close));

    expect(onDismissPress).toHaveBeenCalledTimes(1);
  });
});
