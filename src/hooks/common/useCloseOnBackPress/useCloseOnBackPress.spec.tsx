import { renderHook } from '@testing-library/react-native';
import { BackHandler } from 'react-native';
import { useCloseOnBackPress } from './useCloseOnBackPress';

describe('Closing an open layer with the system back button', () => {
  let registeredHandlers: Array<() => boolean>;
  let addEventListenerSpy: jest.SpyInstance;

  const pressSystemBack = () => {
    for (const handler of [...registeredHandlers].reverse()) {
      if (handler()) {
        return;
      }
    }
  };

  const registerScreenHandler = (handler: () => boolean) => {
    return BackHandler.addEventListener('hardwareBackPress', handler);
  };

  beforeEach(() => {
    registeredHandlers = [];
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

  test('when the layer is closed, then the system back button is left to the screen below', () => {
    const onClose = jest.fn();
    renderHook(() => useCloseOnBackPress(false, onClose));

    pressSystemBack();

    expect(registeredHandlers).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();
  });

  test('when the layer is open, then the system back button closes it', () => {
    const onClose = jest.fn();
    renderHook(() => useCloseOnBackPress(true, onClose));

    pressSystemBack();

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('when the layer cannot be closed, then the system back button does nothing while it is open', () => {
    const onClose = jest.fn();
    const screenAction = jest.fn(() => true);
    registerScreenHandler(screenAction);
    renderHook(() => useCloseOnBackPress(true, onClose, false));

    pressSystemBack();

    expect(onClose).not.toHaveBeenCalled();
    expect(screenAction).not.toHaveBeenCalled();
  });

  test('when the layer closes, then the system back button is left to the screen below again', () => {
    const onClose = jest.fn();
    const { rerender } = renderHook(({ isOpen }) => useCloseOnBackPress(isOpen, onClose), {
      initialProps: { isOpen: true },
    });

    rerender({ isOpen: false });
    pressSystemBack();

    expect(registeredHandlers).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();
  });

  test('when the layer is removed while open, then the system back button is left to the screen below again', () => {
    const onClose = jest.fn();
    const { unmount } = renderHook(() => useCloseOnBackPress(true, onClose));

    unmount();
    pressSystemBack();

    expect(registeredHandlers).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();
  });

  test('when the screen behind redraws with a new close action, then the layer keeps its place and runs the new action', () => {
    const firstOnClose = jest.fn();
    const newOnClose = jest.fn();
    const { rerender } = renderHook(({ onClose }) => useCloseOnBackPress(true, onClose), {
      initialProps: { onClose: firstOnClose },
    });

    rerender({ onClose: newOnClose });
    pressSystemBack();

    expect(addEventListenerSpy).toHaveBeenCalledTimes(1);
    expect(newOnClose).toHaveBeenCalledTimes(1);
    expect(firstOnClose).not.toHaveBeenCalled();
  });

  test('when a layer opens over a screen that handles the system back button, then only the layer closes', () => {
    const onClose = jest.fn();
    const screenAction = jest.fn(() => true);
    registerScreenHandler(screenAction);
    const { rerender } = renderHook(({ isOpen }) => useCloseOnBackPress(isOpen, onClose), {
      initialProps: { isOpen: true },
    });

    pressSystemBack();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screenAction).not.toHaveBeenCalled();

    rerender({ isOpen: false });
    pressSystemBack();

    expect(screenAction).toHaveBeenCalledTimes(1);
  });

  test('when the screen handler is registered again while a layer is closed and the layer then opens, then the layer still closes first', () => {
    const onClose = jest.fn();
    const screenAction = jest.fn(() => true);
    const firstSubscription = registerScreenHandler(screenAction);
    const { rerender } = renderHook(({ isOpen }) => useCloseOnBackPress(isOpen, onClose), {
      initialProps: { isOpen: false },
    });

    firstSubscription.remove();
    registerScreenHandler(screenAction);
    rerender({ isOpen: true });
    pressSystemBack();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screenAction).not.toHaveBeenCalled();
  });

  test('when the dialog below becomes closable while another one is open on top, then the system back button still closes the one on top', () => {
    const lowerOnClose = jest.fn();
    const upperOnClose = jest.fn();
    const { rerender: rerenderLower } = renderHook(
      ({ isCloseEnabled }) => useCloseOnBackPress(true, lowerOnClose, isCloseEnabled),
      { initialProps: { isCloseEnabled: false } },
    );
    renderHook(() => useCloseOnBackPress(true, upperOnClose, true));

    rerenderLower({ isCloseEnabled: true });
    pressSystemBack();

    expect(upperOnClose).toHaveBeenCalledTimes(1);
    expect(lowerOnClose).not.toHaveBeenCalled();
  });
});
