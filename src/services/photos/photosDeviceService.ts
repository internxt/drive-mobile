import { AxiosResponseError } from '@internxt/sdk/dist/shared/types/errors';
import { HTTP_CONFLICT, HTTP_NOT_FOUND } from 'src/services/common/httpStatusCodes';
import { SdkManager } from 'src/services/common/sdk/SdkManager';
import { PhotoDevice } from '@internxt/sdk/dist/drive/photos';
import asyncStorageService from 'src/services/AsyncStorageService';
import { logger } from 'src/services/common';
import { AsyncStorageKey } from 'src/types';
import { PhotoDeviceListTimeoutError, PhotoDeviceNameConflictError } from './errors';

export const DEVICE_LIST_TIMEOUT_MS = 15_000;
export const DEVICE_LIST_REUSE_MS = 5 * 60 * 1000;

export interface PhotoDeviceOption {
  uuid: string;
  name: string;
}

export interface DeviceListResult {
  devices: { uuid: string }[];
  isFromNetwork: boolean;
}

const UNIQUE_ID_SUFFIX_PATTERN = / \([^()]*\)$/;
const stripUniqueIdSuffix = (plainName: string): string => plainName.replace(UNIQUE_ID_SUFFIX_PATTERN, '');

export const sortDeviceOptionsAlphabetically = (devices: PhotoDeviceOption[]): PhotoDeviceOption[] =>
  [...devices].sort((a, b) => a.name.localeCompare(b.name));

export const toDeviceOptions = (devices: PhotoDevice[]): PhotoDeviceOption[] =>
  sortDeviceOptionsAlphabetically(
    devices
      .filter((device) => device.status === 'EXISTS')
      .map((device) => ({ uuid: device.uuid, name: stripUniqueIdSuffix(device.plainName) })),
  );

class PhotosDeviceService {
  private pendingDeviceListRequest: Promise<PhotoDeviceOption[]> | null = null;
  private lastNetworkResult: { options: PhotoDeviceOption[]; receivedAt: number } | null = null;
  private deviceListGeneration = 0;

  constructor(private readonly sdk: SdkManager) {}

  listDevices(): Promise<PhotoDevice[]> {
    return this.sdk.photos.listDevices();
  }

  resetDeviceListState(): void {
    this.deviceListGeneration += 1;
    this.pendingDeviceListRequest = null;
    this.lastNetworkResult = null;
  }

  /**
   * Lists the device options, reusing a network result younger than `DEVICE_LIST_REUSE_MS` and any
   * request already in flight. Every successful request writes the cache. Has no timeout.
   */
  listDeviceOptions(): Promise<PhotoDeviceOption[]> {
    const reusableResult = this.lastNetworkResult;
    if (reusableResult && Date.now() - reusableResult.receivedAt < DEVICE_LIST_REUSE_MS) {
      return Promise.resolve(reusableResult.options);
    }
    return this.pendingDeviceListRequest ?? this.requestDeviceOptions();
  }

  /**
   * Lists the devices, waiting at most `DEVICE_LIST_TIMEOUT_MS` for the server. When the server is
   * slow or fails, answers from the cache written by the last successful listing, or with only the
   * current device when there is no cache. A listing that finishes after the timeout still writes the cache.
   * A network result is reused for `DEVICE_LIST_REUSE_MS`; a fallback result never is.
   */
  async listDevicesWithFallback(currentDeviceId: string | null): Promise<DeviceListResult> {
    const request = this.listDeviceOptions();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const rejectWhenTimedOut = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => reject(new PhotoDeviceListTimeoutError()), DEVICE_LIST_TIMEOUT_MS);
    });
    try {
      const options = await Promise.race([request, rejectWhenTimedOut]);
      return { devices: options.map(({ uuid }) => ({ uuid })), isFromNetwork: true };
    } catch (error) {
      if (error instanceof PhotoDeviceListTimeoutError) {
        request.catch((lateError) => {
          logger.warn('[PhotosDeviceService] Late device list request failed', { error: lateError });
        });
      }
      logger.warn('[PhotosDeviceService] Device list unavailable, using the cached list', { error });
      return this.readFallbackDevices(currentDeviceId);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private requestDeviceOptions(): Promise<PhotoDeviceOption[]> {
    const request = (async () => {
      const generation = this.deviceListGeneration;
      const options = toDeviceOptions(await this.listDevices());
      if (generation !== this.deviceListGeneration) {
        return options;
      }
      this.lastNetworkResult = { options, receivedAt: Date.now() };
      try {
        await asyncStorageService.saveItem(AsyncStorageKey.PhotosDevicesCache, JSON.stringify(options));
      } catch (error) {
        logger.warn('[PhotosDeviceService] Failed to cache the device list', { error });
      }
      return options;
    })();
    this.pendingDeviceListRequest = request;
    const clearPendingRequest = () => {
      if (this.pendingDeviceListRequest === request) {
        this.pendingDeviceListRequest = null;
      }
    };
    request.then(clearPendingRequest, clearPendingRequest);
    return request;
  }

  private async readFallbackDevices(currentDeviceId: string | null): Promise<DeviceListResult> {
    const cachedDevices = await this.readCachedDeviceOptions();
    if (cachedDevices.length > 0) {
      const devices = cachedDevices.map(({ uuid }) => ({ uuid }));
      if (currentDeviceId && !devices.some(({ uuid }) => uuid === currentDeviceId)) {
        devices.push({ uuid: currentDeviceId });
      }
      return { devices, isFromNetwork: false };
    }
    if (currentDeviceId) {
      return { devices: [{ uuid: currentDeviceId }], isFromNetwork: false };
    }
    return { devices: [], isFromNetwork: false };
  }

  private async readCachedDeviceOptions(): Promise<PhotoDeviceOption[]> {
    try {
      const cached = await asyncStorageService.getItem(AsyncStorageKey.PhotosDevicesCache);
      return cached ? (JSON.parse(cached) as PhotoDeviceOption[]) : [];
    } catch (error) {
      logger.warn('[PhotosDeviceService] Failed to read the cached device list', { error });
      return [];
    }
  }

  async createDevice(deviceName: string): Promise<PhotoDevice> {
    try {
      const createdDevice = await this.sdk.photos.createDevice(deviceName);
      this.resetDeviceListState();
      return createdDevice;
    } catch (err) {
      if (err instanceof AxiosResponseError && err.status === HTTP_CONFLICT) {
        throw new PhotoDeviceNameConflictError(deviceName);
      }
      throw err;
    }
  }

  async getDevice(uuid: string): Promise<PhotoDevice | null> {
    try {
      return await this.sdk.photos.getDevice(uuid);
    } catch (err) {
      if (err instanceof AxiosResponseError && err.status === HTTP_NOT_FOUND) {
        return null;
      }
      throw err;
    }
  }

  deleteDevice(uuid: string): Promise<void> {
    return this.sdk.photos.deleteDevice(uuid);
  }

  renameDevice(uuid: string, deviceName: string): Promise<PhotoDevice> {
    return this.sdk.photos.renameDevice(uuid, deviceName);
  }
}

export const photosDeviceService = new PhotosDeviceService(SdkManager.getInstance());
