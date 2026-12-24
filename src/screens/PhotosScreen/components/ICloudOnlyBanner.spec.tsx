import { fireEvent, render, screen } from '@testing-library/react-native';
import strings from 'assets/lang/strings';
import ICloudOnlyBanner from './ICloudOnlyBanner';

jest.mock('src/hooks/useColor', () => ({ __esModule: true, default: () => () => 'black' }));

describe('banner about assets that are only in iCloud', () => {
  const onManagePress = jest.fn();
  const onDismissPress = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    render(<ICloudOnlyBanner onManagePress={onManagePress} onDismissPress={onDismissPress} />);
  });

  test('when the user taps the text, then the download settings are opened', () => {
    fireEvent.press(screen.getByText(strings.screens.photos.iCloudOnly.manageCta));

    expect(onManagePress).toHaveBeenCalledTimes(1);
    expect(onDismissPress).not.toHaveBeenCalled();
  });

  test('when the user taps the close button, then only the banner is closed', () => {
    fireEvent.press(screen.getByLabelText(strings.buttons.close));

    expect(onDismissPress).toHaveBeenCalledTimes(1);
    expect(onManagePress).not.toHaveBeenCalled();
  });
});
