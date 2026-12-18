import { render } from '@testing-library/react-native';
import { BackHandler, View } from 'react-native';

import BottomModal, { BottomModalProps } from './index';

jest.mock('react-native-modal', () => ({
  __esModule: true,
  default: ({ isVisible, children }: { isVisible: boolean; children: JSX.Element }) => (isVisible ? children : null),
}));

jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('../../../hooks/useColor', () => ({
  __esModule: true,
  default: () => () => '#000000',
}));

const renderSheet = (props: Partial<BottomModalProps> = {}) => {
  const onClosed = props.onClosed ?? jest.fn();
  const screen = render(
    <BottomModal isOpen onClosed={onClosed} {...props}>
      <View />
    </BottomModal>,
  );
  return { screen, onClosed };
};

describe('Bottom sheet and the system back button', () => {
  const removeSubscription = jest.fn();
  let addEventListenerSpy: jest.SpyInstance;

  const pressSystemBackButton = (): boolean => {
    const handler = addEventListenerSpy.mock.calls.at(-1)[1] as () => boolean;
    return handler();
  };

  beforeEach(() => {
    jest.clearAllMocks();
    addEventListenerSpy = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove: removeSubscription });
  });

  test('when the sheet is closed, then the system back button is left to the screen below', () => {
    renderSheet({ isOpen: false });

    expect(addEventListenerSpy).not.toHaveBeenCalled();
  });

  test('when the sheet is open, then the system back button closes it', () => {
    const { onClosed } = renderSheet();

    const isHandled = pressSystemBackButton();

    expect(isHandled).toBe(true);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  test('when the sheet cannot be closed with the back button, then the system back button does nothing while it is open', () => {
    const { onClosed } = renderSheet({ backButtonClose: false });

    const isHandled = pressSystemBackButton();

    expect(isHandled).toBe(true);
    expect(onClosed).not.toHaveBeenCalled();
  });

  test('when the sheet closes, then the system back button is left to the screen below again', () => {
    const onClosed = jest.fn();
    const { screen } = renderSheet({ onClosed });

    screen.rerender(
      <BottomModal isOpen={false} onClosed={onClosed}>
        <View />
      </BottomModal>,
    );

    expect(removeSubscription).toHaveBeenCalledTimes(1);
  });

  test('when the screen behind redraws with a new close action, then the sheet keeps its place for the system back button', () => {
    const firstOnClosed = jest.fn();
    const newOnClosed = jest.fn();
    const { screen } = renderSheet({ onClosed: firstOnClosed });

    screen.rerender(
      <BottomModal isOpen onClosed={newOnClosed}>
        <View />
      </BottomModal>,
    );
    pressSystemBackButton();

    expect(addEventListenerSpy).toHaveBeenCalledTimes(1);
    expect(newOnClosed).toHaveBeenCalledTimes(1);
    expect(firstOnClosed).not.toHaveBeenCalled();
  });
});
