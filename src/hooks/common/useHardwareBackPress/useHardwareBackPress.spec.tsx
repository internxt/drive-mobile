const mockIsFocused = jest.fn();

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ isFocused: mockIsFocused }),
}));

import { renderHook } from '@testing-library/react-native';
import { BackHandler } from 'react-native';
import { useCloseOnBackPress } from 'src/hooks/common/useCloseOnBackPress/useCloseOnBackPress';
import { useHardwareBackPress } from './useHardwareBackPress';

describe('System back button handling', () => {
  let registeredHandlers: Array<() => boolean>;
  let addEventListenerSpy: jest.SpyInstance;

  const pressSystemBack = () => {
    for (const handler of [...registeredHandlers].reverse()) {
      if (handler()) {
        return true;
      }
    }
    return false;
  };

  beforeEach(() => {
    registeredHandlers = [];
    mockIsFocused.mockReset();
    mockIsFocused.mockReturnValue(true);
    addEventListenerSpy = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      registeredHandlers.push(handler as () => boolean);
      return {
        remove: () => {
          registeredHandlers = registeredHandlers.filter((registered) => registered !== handler);
        },
      };
    });
  });

  afterEach(() => {
    addEventListenerSpy.mockRestore();
  });

  test('when the screen is not focused, then the system back button is left to the navigation', () => {
    mockIsFocused.mockReturnValue(false);
    const handleBackAction = jest.fn();
    renderHook(() => useHardwareBackPress(handleBackAction));

    const isHandled = pressSystemBack();

    expect(isHandled).toBe(false);
    expect(handleBackAction).not.toHaveBeenCalled();
  });

  test('when the screen is focused, then the system back button runs the action of the screen', () => {
    const handleBackAction = jest.fn();
    renderHook(() => useHardwareBackPress(handleBackAction));

    const isHandled = pressSystemBack();

    expect(isHandled).toBe(true);
    expect(handleBackAction).toHaveBeenCalledTimes(1);
  });

  test('when the screen loses focus and gets it back, then the system back button runs the action of the screen again', () => {
    const handleBackAction = jest.fn();
    renderHook(() => useHardwareBackPress(handleBackAction));

    mockIsFocused.mockReturnValue(false);
    const isHandledWhileBlurred = pressSystemBack();
    mockIsFocused.mockReturnValue(true);
    const isHandledWhenFocused = pressSystemBack();

    expect(isHandledWhileBlurred).toBe(false);
    expect(isHandledWhenFocused).toBe(true);
    expect(handleBackAction).toHaveBeenCalledTimes(1);
  });

  test('when a sheet opens while the screen is not focused and the screen gets the focus back, then the system back button closes the sheet first', () => {
    const handleBackAction = jest.fn();
    const onCloseSheet = jest.fn();
    mockIsFocused.mockReturnValue(false);
    renderHook(() => useHardwareBackPress(handleBackAction));
    const { rerender } = renderHook(({ isOpen }) => useCloseOnBackPress(isOpen, onCloseSheet), {
      initialProps: { isOpen: true },
    });
    mockIsFocused.mockReturnValue(true);

    pressSystemBack();

    expect(onCloseSheet).toHaveBeenCalledTimes(1);
    expect(handleBackAction).not.toHaveBeenCalled();

    rerender({ isOpen: false });
    pressSystemBack();

    expect(handleBackAction).toHaveBeenCalledTimes(1);
  });

  test('when the screen redraws with a new action, then the system back button keeps its place and runs the new action', () => {
    const firstBackAction = jest.fn();
    const newBackAction = jest.fn();
    const { rerender } = renderHook(({ action }) => useHardwareBackPress(action), {
      initialProps: { action: firstBackAction },
    });

    rerender({ action: newBackAction });
    pressSystemBack();

    expect(addEventListenerSpy).toHaveBeenCalledTimes(1);
    expect(newBackAction).toHaveBeenCalledTimes(1);
    expect(firstBackAction).not.toHaveBeenCalled();
  });

  test('when the screen is removed, then the system back button is left to the navigation', () => {
    const handleBackAction = jest.fn();
    const { unmount } = renderHook(() => useHardwareBackPress(handleBackAction));

    unmount();
    const isHandled = pressSystemBack();

    expect(isHandled).toBe(false);
    expect(registeredHandlers).toHaveLength(0);
    expect(handleBackAction).not.toHaveBeenCalled();
  });
});
