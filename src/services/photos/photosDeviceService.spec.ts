import { AxiosResponseError } from '@internxt/sdk/dist/shared/types/errors';
import asyncStorageService from 'src/services/AsyncStorageService';
import { SdkManager } from 'src/services/common/sdk/SdkManager';
import { AsyncStorageKey } from 'src/types';
import { PhotoDeviceNameConflictError } from './errors';
import { DEVICE_LIST_REUSE_MS, DEVICE_LIST_TIMEOUT_MS, photosDeviceService } from './photosDeviceService';

jest.mock('src/services/AsyncStorageService', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(),
    saveItem: jest.fn(),
  },
}));

jest.mock('src/services/common', () => ({
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

jest.mock('src/services/common/sdk/SdkManager', () => ({
  SdkManager: {
    getInstance: jest.fn().mockReturnValue({
      photos: {
        listDevices: jest.fn(),
        createDevice: jest.fn(),
        getDevice: jest.fn(),
        deleteDevice: jest.fn(),
        renameDevice: jest.fn(),
      },
    }),
  },
}));

const { photos: mockPhotos } = SdkManager.getInstance() as unknown as { photos: Record<string, jest.Mock> };

const existingDevice = {
  uuid: 'device-uuid-1',
  plainName: 'Internxt iPhone',
  bucket: 'photos-bucket',
  status: 'EXISTS' as const,
};

const mockAsyncStorageService = asyncStorageService as jest.Mocked<typeof asyncStorageService>;

const makeAxiosError = (status: number) =>
  new AxiosResponseError('error', 'GET /photos/devices', {
    status,
    data: {},
    headers: {},
    config: {} as never,
    statusText: '',
  });

describe('photosDeviceService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('listDevices', () => {
    test('when the server returns a list of devices, then they are returned', async () => {
      mockPhotos.listDevices.mockResolvedValue([existingDevice]);

      const result = await photosDeviceService.listDevices();

      expect(result).toEqual([existingDevice]);
      expect(mockPhotos.listDevices).toHaveBeenCalledTimes(1);
    });

    test('when the SDK throws, then the error propagates', async () => {
      mockPhotos.listDevices.mockRejectedValue(new Error('network error'));

      await expect(photosDeviceService.listDevices()).rejects.toThrow('network error');
    });
  });

  describe('listDevicesWithFallback', () => {
    const CURRENT_DEVICE_ID = 'current-device-uuid';
    const cachedOptions = [{ uuid: 'cached-uuid', name: 'Cached device' }];
    let clockMs = 0;

    const makeDeferredDevices = () => {
      let resolveDevices: (devices: unknown[]) => void = () => undefined;
      const promise = new Promise<unknown[]>((resolve) => {
        resolveDevices = resolve;
      });
      return { promise, resolveDevices };
    };

    beforeEach(() => {
      jest.useFakeTimers();
      clockMs += DEVICE_LIST_REUSE_MS * 2;
      jest.setSystemTime(clockMs);
      mockAsyncStorageService.getItem.mockResolvedValue(null);
      mockAsyncStorageService.saveItem.mockResolvedValue(undefined);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    test('when the server answers in time, then the devices come from the network and the cache is written', async () => {
      mockPhotos.listDevices.mockResolvedValue([existingDevice]);

      const result = await photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);

      expect(result).toEqual({ devices: [{ uuid: 'device-uuid-1' }], isFromNetwork: true });
      expect(mockAsyncStorageService.saveItem).toHaveBeenCalledWith(
        AsyncStorageKey.PhotosDevicesCache,
        JSON.stringify([{ uuid: 'device-uuid-1', name: 'Internxt iPhone' }]),
      );
    });

    test('when the server is too slow and a cached list exists, then the cached devices are returned as not from the network', async () => {
      const slowRequest = makeDeferredDevices();
      mockPhotos.listDevices.mockReturnValue(slowRequest.promise);
      mockAsyncStorageService.getItem.mockResolvedValue(JSON.stringify(cachedOptions));

      const resultPromise = photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);
      await jest.advanceTimersByTimeAsync(DEVICE_LIST_TIMEOUT_MS);
      const result = await resultPromise;
      slowRequest.resolveDevices([]);
      await jest.advanceTimersByTimeAsync(0);

      expect(result).toEqual({
        devices: [{ uuid: 'cached-uuid' }, { uuid: CURRENT_DEVICE_ID }],
        isFromNetwork: false,
      });
    });

    test('when the server is too slow and there is no cached list, then only the current device is returned', async () => {
      const slowRequest = makeDeferredDevices();
      mockPhotos.listDevices.mockReturnValue(slowRequest.promise);

      const resultPromise = photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);
      await jest.advanceTimersByTimeAsync(DEVICE_LIST_TIMEOUT_MS);
      const result = await resultPromise;
      slowRequest.resolveDevices([]);
      await jest.advanceTimersByTimeAsync(0);

      expect(result).toEqual({ devices: [{ uuid: CURRENT_DEVICE_ID }], isFromNetwork: false });
    });

    test('when the request fails and a cached list exists, then the cached devices are returned', async () => {
      mockPhotos.listDevices.mockRejectedValue(new Error('network error'));
      mockAsyncStorageService.getItem.mockResolvedValue(JSON.stringify(cachedOptions));

      const result = await photosDeviceService.listDevicesWithFallback(null);

      expect(result).toEqual({ devices: [{ uuid: 'cached-uuid' }], isFromNetwork: false });
    });

    test('when the cached list does not include the current device, then it is added to the fallback list', async () => {
      mockPhotos.listDevices.mockRejectedValue(new Error('network error'));
      mockAsyncStorageService.getItem.mockResolvedValue(JSON.stringify(cachedOptions));

      const result = await photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);

      expect(result).toEqual({
        devices: [{ uuid: 'cached-uuid' }, { uuid: CURRENT_DEVICE_ID }],
        isFromNetwork: false,
      });
    });

    test('when the device list state is reset, then the next call asks the server again', async () => {
      mockPhotos.listDevices.mockResolvedValue([existingDevice]);

      await photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);
      photosDeviceService.resetDeviceListState();
      await photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);

      expect(mockPhotos.listDevices).toHaveBeenCalledTimes(2);
    });

    test('when the device list is reset while a request is still running, then the late answer is neither kept nor saved', async () => {
      const slowRequest = makeDeferredDevices();
      mockPhotos.listDevices.mockReturnValueOnce(slowRequest.promise);
      mockPhotos.listDevices.mockResolvedValue([existingDevice]);

      const firstCall = photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);
      photosDeviceService.resetDeviceListState();
      slowRequest.resolveDevices([existingDevice]);
      await firstCall;
      await jest.advanceTimersByTimeAsync(0);

      expect(mockAsyncStorageService.saveItem).not.toHaveBeenCalledWith(
        AsyncStorageKey.PhotosDevicesCache,
        expect.anything(),
      );

      await photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);

      expect(mockPhotos.listDevices).toHaveBeenCalledTimes(2);
    });

    test('when a device is created, then the next listing asks the server again', async () => {
      mockPhotos.listDevices.mockResolvedValue([existingDevice]);
      mockPhotos.createDevice.mockResolvedValue(existingDevice);

      await photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);
      await photosDeviceService.createDevice('New device');
      await photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);

      expect(mockPhotos.listDevices).toHaveBeenCalledTimes(2);
    });

    test('when the request fails and nothing is known, then an empty list is returned', async () => {
      mockPhotos.listDevices.mockRejectedValue(new Error('network error'));

      const result = await photosDeviceService.listDevicesWithFallback(null);

      expect(result).toEqual({ devices: [], isFromNetwork: false });
    });

    test('when a second call arrives within the reuse window, then the server is not asked again', async () => {
      mockPhotos.listDevices.mockResolvedValue([existingDevice]);

      await photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);
      const secondResult = await photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);

      expect(mockPhotos.listDevices).toHaveBeenCalledTimes(1);
      expect(secondResult).toEqual({ devices: [{ uuid: 'device-uuid-1' }], isFromNetwork: true });
    });

    test('when the first call timed out and its request is still running, then the next call waits for that same request', async () => {
      const slowRequest = makeDeferredDevices();
      mockPhotos.listDevices.mockReturnValue(slowRequest.promise);

      const firstCall = photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);
      await jest.advanceTimersByTimeAsync(DEVICE_LIST_TIMEOUT_MS);
      await firstCall;
      const secondCall = photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);
      slowRequest.resolveDevices([existingDevice]);
      const secondResult = await secondCall;

      expect(mockPhotos.listDevices).toHaveBeenCalledTimes(1);
      expect(secondResult).toEqual({ devices: [{ uuid: 'device-uuid-1' }], isFromNetwork: true });
    });

    test('when the request finishes after the timeout, then the cache is still written', async () => {
      const slowRequest = makeDeferredDevices();
      mockPhotos.listDevices.mockReturnValue(slowRequest.promise);

      const resultPromise = photosDeviceService.listDevicesWithFallback(CURRENT_DEVICE_ID);
      await jest.advanceTimersByTimeAsync(DEVICE_LIST_TIMEOUT_MS);
      await resultPromise;
      expect(mockAsyncStorageService.saveItem).not.toHaveBeenCalled();
      slowRequest.resolveDevices([existingDevice]);
      await jest.advanceTimersByTimeAsync(0);

      expect(mockAsyncStorageService.saveItem).toHaveBeenCalledWith(
        AsyncStorageKey.PhotosDevicesCache,
        JSON.stringify([{ uuid: 'device-uuid-1', name: 'Internxt iPhone' }]),
      );
    });
  });

  describe('listDeviceOptions', () => {
    beforeEach(() => {
      photosDeviceService.resetDeviceListState();
      mockAsyncStorageService.saveItem.mockResolvedValue(undefined);
    });

    test('when two calls overlap, then only one request is made and both get the same options', async () => {
      mockPhotos.listDevices.mockResolvedValue([existingDevice]);

      const [firstOptions, secondOptions] = await Promise.all([
        photosDeviceService.listDeviceOptions(),
        photosDeviceService.listDeviceOptions(),
      ]);

      expect(mockPhotos.listDevices).toHaveBeenCalledTimes(1);
      expect(firstOptions).toEqual([{ uuid: 'device-uuid-1', name: 'Internxt iPhone' }]);
      expect(secondOptions).toEqual(firstOptions);
    });

    test('when a call arrives within the reuse window, then no request is made', async () => {
      mockPhotos.listDevices.mockResolvedValue([existingDevice]);

      await photosDeviceService.listDeviceOptions();
      const options = await photosDeviceService.listDeviceOptions();

      expect(mockPhotos.listDevices).toHaveBeenCalledTimes(1);
      expect(options).toEqual([{ uuid: 'device-uuid-1', name: 'Internxt iPhone' }]);
    });
  });

  describe('createDevice', () => {
    test('when a device is created successfully, then the created device is returned', async () => {
      mockPhotos.createDevice.mockResolvedValue(existingDevice);

      const result = await photosDeviceService.createDevice('Internxt iPhone');

      expect(result).toEqual(existingDevice);
      expect(mockPhotos.createDevice).toHaveBeenCalledWith('Internxt iPhone');
    });

    test('when the server returns 409, then a PhotoDeviceNameConflictError is thrown', async () => {
      mockPhotos.createDevice.mockRejectedValue(makeAxiosError(409));

      await expect(photosDeviceService.createDevice('Internxt iPhone')).rejects.toThrow(PhotoDeviceNameConflictError);
    });

    test('when the server returns another error, then it propagates unchanged', async () => {
      mockPhotos.createDevice.mockRejectedValue(makeAxiosError(500));

      await expect(photosDeviceService.createDevice('Internxt iPhone')).rejects.toBeInstanceOf(AxiosResponseError);
    });
  });

  describe('getDevice', () => {
    test('when the device is found, then it is returned', async () => {
      mockPhotos.getDevice.mockResolvedValue(existingDevice);

      const result = await photosDeviceService.getDevice('device-uuid-1');

      expect(result).toEqual(existingDevice);
      expect(mockPhotos.getDevice).toHaveBeenCalledWith('device-uuid-1');
    });

    test('when the device is not found, then null is returned', async () => {
      mockPhotos.getDevice.mockRejectedValue(makeAxiosError(404));

      const result = await photosDeviceService.getDevice('device-uuid-missing');

      expect(result).toBeNull();
    });

    test('when the server returns a non-404 error, then it propagates', async () => {
      mockPhotos.getDevice.mockRejectedValue(makeAxiosError(500));

      await expect(photosDeviceService.getDevice('device-uuid-1')).rejects.toBeInstanceOf(AxiosResponseError);
    });
  });

  describe('deleteDevice', () => {
    test('when the device is deleted successfully, then the call resolves without error', async () => {
      mockPhotos.deleteDevice.mockResolvedValue(undefined);

      await expect(photosDeviceService.deleteDevice('device-uuid-1')).resolves.toBeUndefined();
      expect(mockPhotos.deleteDevice).toHaveBeenCalledWith('device-uuid-1');
    });

    test('when the server returns an error, then it propagates', async () => {
      mockPhotos.deleteDevice.mockRejectedValue(makeAxiosError(500));

      await expect(photosDeviceService.deleteDevice('device-uuid-1')).rejects.toBeInstanceOf(AxiosResponseError);
    });
  });

  describe('renameDevice', () => {
    test('when the device is renamed successfully, then the updated device is returned', async () => {
      const updatedDevice = { ...existingDevice, plainName: 'New name' };
      mockPhotos.renameDevice.mockResolvedValue(updatedDevice);

      const result = await photosDeviceService.renameDevice('device-uuid-1', 'New name');

      expect(result).toEqual(updatedDevice);
      expect(mockPhotos.renameDevice).toHaveBeenCalledWith('device-uuid-1', 'New name');
    });

    test('when the server returns an error, then it propagates', async () => {
      mockPhotos.renameDevice.mockRejectedValue(makeAxiosError(500));

      await expect(photosDeviceService.renameDevice('device-uuid-1', 'New name')).rejects.toBeInstanceOf(
        AxiosResponseError,
      );
    });
  });
});
