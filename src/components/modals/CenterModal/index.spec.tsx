import { render } from '@testing-library/react-native';
import { BackHandler, Keyboard, View } from 'react-native';

import CenterModal, { CenterModalProps } from './index';

jest.mock('react-native-modal', () => ({
  __esModule: true,
  default: ({ isVisible, children }: { isVisible: boolean; children: JSX.Element }) => (isVisible ? children : null),
}));

jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));

jest.mock('../../../hooks/useColor', () => ({
  __esModule: true,
  default: () => () => '#000000',
}));

const renderDialog = (props: Partial<CenterModalProps> = {}) => {
  const onClosed = props.onClosed ?? jest.fn();
  const screen = render(
    <CenterModal isOpen onClosed={onClosed} {...props}>
      <View />
    </CenterModal>,
  );
  return { screen, onClosed };
};

describe('Dialog and the system back button', () => {
  const removeSubscription = jest.fn();
  let addEventListenerSpy: jest.SpyInstance;
  let dismissKeyboardSpy: jest.SpyInstance;

  const pressSystemBackButton = (): boolean => {
    const handler = addEventListenerSpy.mock.calls.at(-1)[1] as () => boolean;
    return handler();
  };

  beforeEach(() => {
    jest.clearAllMocks();
    addEventListenerSpy = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove: removeSubscription });
    dismissKeyboardSpy = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);
  });

  test('when the dialog is closed, then the system back button is left to the screen below', () => {
    renderDialog({ isOpen: false });

    expect(addEventListenerSpy).not.toHaveBeenCalled();
  });

  test('when the dialog is open, then the system back button closes it', () => {
    const { onClosed } = renderDialog();

    const isHandled = pressSystemBackButton();

    expect(isHandled).toBe(true);
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(dismissKeyboardSpy).toHaveBeenCalledTimes(1);
  });

  test('when the dialog cannot be closed with the back button, then the system back button does nothing while it is open', () => {
    const { onClosed } = renderDialog({ backButtonClose: false });

    const isHandled = pressSystemBackButton();

    expect(isHandled).toBe(true);
    expect(onClosed).not.toHaveBeenCalled();
    expect(dismissKeyboardSpy).not.toHaveBeenCalled();
  });

  test('when the dialog closes, then the system back button is left to the screen below again', () => {
    const onClosed = jest.fn();
    const { screen } = renderDialog({ onClosed });

    screen.rerender(
      <CenterModal isOpen={false} onClosed={onClosed}>
        <View />
      </CenterModal>,
    );

    expect(removeSubscription).toHaveBeenCalledTimes(1);
  });

  test('when the screen behind redraws with a new close action, then the dialog keeps its place for the system back button', () => {
    const firstOnClosed = jest.fn();
    const newOnClosed = jest.fn();
    const { screen } = renderDialog({ onClosed: firstOnClosed });

    screen.rerender(
      <CenterModal isOpen onClosed={newOnClosed}>
        <View />
      </CenterModal>,
    );
    pressSystemBackButton();

    expect(addEventListenerSpy).toHaveBeenCalledTimes(1);
    expect(newOnClosed).toHaveBeenCalledTimes(1);
    expect(firstOnClosed).not.toHaveBeenCalled();
  });
});
