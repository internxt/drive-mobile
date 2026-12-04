import { act, renderHook } from '@testing-library/react-native';
import asyncStorageService from 'src/services/AsyncStorageService';
import { photosDeviceService, toDeviceOptions } from 'src/services/photos/photosDeviceService';
import { useAppSelector } from 'src/store/hooks';
import { usePhotoDevices } from './usePhotoDevices';

jest.mock('src/services/photos/photosDeviceService', () => ({
  ...jest.requireActual('src/services/photos/photosDeviceService'),
  photosDeviceService: {
    listDevices: jest.fn(),
    listDeviceOptions: jest.fn(),
  },
}));

jest.mock('src/services/AsyncStorageService', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(),
    saveItem: jest.fn(),
  },
}));

jest.mock('src/store/hooks', () => ({
  useAppSelector: jest.fn(),
}));

jest.mock('src/services/common', () => ({
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

const mockPhotosDeviceService = photosDeviceService as jest.Mocked<typeof photosDeviceService>;
const mockAsyncStorageService = asyncStorageService as jest.Mocked<typeof asyncStorageService>;
const mockUseAppSelector = useAppSelector as jest.Mock;

const flushAsync = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

const mockCurrentDeviceId = (deviceId: string | null) => {
  mockUseAppSelector.mockImplementation((selector: (s: { photos: { deviceId: string | null } }) => unknown) =>
    selector({ photos: { deviceId } }),
  );
};

beforeEach(() => {
  jest.clearAllMocks();
  mockCurrentDeviceId(null);
  mockAsyncStorageService.getItem.mockResolvedValue(null);
  mockAsyncStorageService.saveItem.mockResolvedValue(undefined);
  mockPhotosDeviceService.listDevices.mockResolvedValue([]);
  mockPhotosDeviceService.listDeviceOptions.mockImplementation(async () =>
    toDeviceOptions(await mockPhotosDeviceService.listDevices()),
  );
});

describe('usePhotoDevices', () => {
  test('when devices are registered, then only devices with EXISTS status are returned', async () => {
    mockPhotosDeviceService.listDevices.mockResolvedValueOnce([
      { uuid: 'd1', plainName: 'iPhone', bucket: 'b1', status: 'EXISTS' },
      { uuid: 'd2', plainName: 'Old iPad', bucket: 'b2', status: 'DELETED' },
    ]);

    const { result } = renderHook(() => usePhotoDevices());
    await act(flushAsync);

    expect(result.current.devices).toEqual([{ uuid: 'd1', name: 'iPhone' }]);
  });

  test('when multiple devices are registered, then they are sorted alphabetically by name', async () => {
    mockPhotosDeviceService.listDevices.mockResolvedValueOnce([
      { uuid: 'd1', plainName: 'Pixel 8', bucket: 'b1', status: 'EXISTS' },
      { uuid: 'd2', plainName: 'MacBook', bucket: 'b2', status: 'EXISTS' },
      { uuid: 'd3', plainName: 'iPhone', bucket: 'b3', status: 'EXISTS' },
    ]);

    const { result } = renderHook(() => usePhotoDevices());
    await act(flushAsync);

    expect(result.current.devices.map((device) => device.name)).toEqual(['iPhone', 'MacBook', 'Pixel 8']);
  });

  test('when listing devices fails, then the device list stays empty instead of throwing', async () => {
    mockPhotosDeviceService.listDevices.mockRejectedValueOnce(new Error('network error'));

    const { result } = renderHook(() => usePhotoDevices());
    await act(flushAsync);

    expect(result.current.devices).toEqual([]);
  });

  test('when a device list is cached, then it is shown immediately without waiting for the network', async () => {
    mockAsyncStorageService.getItem.mockResolvedValueOnce(
      JSON.stringify([{ uuid: 'cached-1', name: 'Cached iPhone' }]),
    );
    let resolveListDevices: (value: Awaited<ReturnType<typeof photosDeviceService.listDevices>>) => void = () =>
      undefined;
    mockPhotosDeviceService.listDevices.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveListDevices = resolve;
      }),
    );

    const { result } = renderHook(() => usePhotoDevices());
    await act(flushAsync);

    expect(result.current.devices).toEqual([{ uuid: 'cached-1', name: 'Cached iPhone' }]);

    await act(async () => {
      resolveListDevices([{ uuid: 'd1', plainName: 'iPhone', bucket: 'b1', status: 'EXISTS' }]);
      await flushAsync();
    });

    expect(result.current.devices).toEqual([{ uuid: 'd1', name: 'iPhone' }]);
  });

  test('when the device filter is opened while a request is pending, then the shared service request is used instead of a new listing', async () => {
    mockPhotosDeviceService.listDevices.mockReturnValue(new Promise(() => undefined));

    const { result } = renderHook(() => usePhotoDevices());
    await act(flushAsync);
    act(() => {
      result.current.reload();
    });
    await act(flushAsync);

    expect(mockPhotosDeviceService.listDeviceOptions).toHaveBeenCalledTimes(2);
    expect(mockAsyncStorageService.saveItem).not.toHaveBeenCalled();
  });

  test('when the cached device list is corrupted, then it is ignored instead of throwing', async () => {
    mockAsyncStorageService.getItem.mockResolvedValueOnce('not valid json');
    mockPhotosDeviceService.listDevices.mockResolvedValueOnce([]);

    const { result } = renderHook(() => usePhotoDevices());
    await act(flushAsync);

    expect(result.current.devices).toEqual([]);
  });

  describe('when a plainName carries a trailing unique id', () => {
    test('when the plainName is "model (uniqueId)", then only the model is shown', async () => {
      mockPhotosDeviceService.listDevices.mockResolvedValueOnce([
        {
          uuid: 'd1',
          plainName: 'iPhone 16 Pro (05B85ECD-97E7-426F-AB2A-3F040D683939)',
          bucket: 'b1',
          status: 'EXISTS',
        },
      ]);

      const { result } = renderHook(() => usePhotoDevices());
      await act(flushAsync);

      expect(result.current.devices).toEqual([{ uuid: 'd1', name: 'iPhone 16 Pro' }]);
    });

    test('when the plainName has no trailing parentheses, then it is shown as-is', async () => {
      mockPhotosDeviceService.listDevices.mockResolvedValueOnce([
        { uuid: 'd1', plainName: 'legacy-android-id', bucket: 'b1', status: 'EXISTS' },
      ]);

      const { result } = renderHook(() => usePhotoDevices());
      await act(flushAsync);

      expect(result.current.devices).toEqual([{ uuid: 'd1', name: 'legacy-android-id' }]);
    });

    test('when the model name itself contains parentheses in the middle, then only the trailing group is stripped', async () => {
      mockPhotosDeviceService.listDevices.mockResolvedValueOnce([
        { uuid: 'd1', plainName: 'Galaxy (2024) (test-android-id)', bucket: 'b1', status: 'EXISTS' },
      ]);

      const { result } = renderHook(() => usePhotoDevices());
      await act(flushAsync);

      expect(result.current.devices).toEqual([{ uuid: 'd1', name: 'Galaxy (2024)' }]);
    });
  });

  test('when the dropdown menu is reopened after devices change on the backend, then reload replaces the list', async () => {
    mockPhotosDeviceService.listDevices.mockResolvedValueOnce([
      { uuid: 'd1', plainName: 'iPhone', bucket: 'b1', status: 'EXISTS' },
    ]);

    const { result } = renderHook(() => usePhotoDevices());
    await act(flushAsync);
    expect(result.current.devices).toEqual([{ uuid: 'd1', name: 'iPhone' }]);

    mockPhotosDeviceService.listDevices.mockResolvedValueOnce([
      { uuid: 'd1', plainName: 'iPhone', bucket: 'b1', status: 'EXISTS' },
      { uuid: 'd2', plainName: 'Pixel 8', bucket: 'b2', status: 'EXISTS' },
    ]);

    await act(async () => {
      await result.current.reload();
    });

    expect(result.current.devices).toEqual([
      { uuid: 'd1', name: 'iPhone' },
      { uuid: 'd2', name: 'Pixel 8' },
    ]);
  });
});
