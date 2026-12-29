import { PhotoDevice } from '@internxt/sdk/dist/drive/photos';
import { AxiosResponseError } from '@internxt/sdk/dist/shared/types/errors';
import * as Application from 'expo-application';
import * as Device from 'expo-device';
import { Platform } from 'react-native';
import uuid from 'react-native-uuid';
import asyncStorageService from 'src/services/AsyncStorageService';
import { logger } from 'src/services/common';
import { HTTP_FORBIDDEN } from 'src/services/common/httpStatusCodes';
import secureStorageService from 'src/services/SecureStorageService';
import { PhotoDeviceAccountUnavailableError, PhotoDeviceNameConflictError } from './errors';
import { PHOTOS_DEVICE_KEY, photoDeviceIdentityStore } from './PhotoDeviceIdentityStore';
import { photosDeviceService } from './photosDeviceService';

const TAG = '[PhotoDeviceManager]';
const DEVICE_KEY_SUFFIX_PATTERN = / \(([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\)$/i;

export interface PhotoDeviceInfo {
  deviceId: string;
  plainName: string;
  bucket: string;
}

/**
 * Returns a stable, opaque per-device identifier. Throws when secure storage cannot be read or written.
 * - Android: androidId
 * - iOS: the stored key, or identifierForVendor stored the first time
 * - Fallback: UUID generated once and persisted in SecureStorage
 *
 * @returns The device's unique identifier.
 */
const getDeviceUniqueId = async (): Promise<string> => {
  if (Platform.OS === 'android') {
    const androidId = Application.getAndroidId?.();
    if (androidId) {
      return androidId;
    }
  }

  const storedDeviceKey = await secureStorageService.getItemOrThrow(PHOTOS_DEVICE_KEY);
  if (storedDeviceKey) {
    return storedDeviceKey;
  }

  const vendorId = Platform.OS === 'ios' ? await Application.getIosIdForVendorAsync() : null;
  const newDeviceKey = vendorId ?? (uuid.v4() as string);
  await secureStorageService.setItem(PHOTOS_DEVICE_KEY, newDeviceKey);
  logger.info(TAG, `Stored new device key=${newDeviceKey} (${vendorId ? 'identifierForVendor' : 'generated'})`);
  return newDeviceKey;
};

/** On iOS, stores the identifier found in the folder name as the device key, unless one is already stored. */
const storeDeviceKeyFromFolderName = async (folderName: string): Promise<void> => {
  if (Platform.OS !== 'ios') {
    return;
  }
  const folderDeviceKey = DEVICE_KEY_SUFFIX_PATTERN.exec(folderName)?.[1];
  if (!folderDeviceKey || (await secureStorageService.getItemOrThrow(PHOTOS_DEVICE_KEY))) {
    return;
  }
  await secureStorageService.setItem(PHOTOS_DEVICE_KEY, folderDeviceKey);
  logger.info(TAG, `Stored device key=${folderDeviceKey} from the reused folder`);
};

const getDisplayName = (): string | null =>
  Platform.OS === 'android' ? (Device.deviceName ?? Device.modelName) : Device.modelName;

const buildDeviceKey = (uniqueId: string): string => {
  const displayName = getDisplayName();
  return displayName ? `${displayName} (${uniqueId})` : uniqueId;
};

const parseDeviceInfo = (device: PhotoDevice): PhotoDeviceInfo => ({
  deviceId: device.uuid,
  plainName: device.plainName,
  bucket: device.bucket,
});

/**
 * Ensures the current device has a folder in the Photos bucket.
 * - Same email + same model = reuse the folder.
 * - Different email or different model = the stored identity is discarded, falls through to create.
 */
class PhotoDeviceManagerService {
  private pendingDeviceFolder: Promise<PhotoDeviceInfo> | null = null;

  /**
   * Ensures the current device has a folder in the Photos bucket, creating one if needed.
   * Concurrent calls while a resolution is in flight share the same result instead of
   * triggering duplicate backend calls.
   *
   * @returns The resolved device folder info.
   */
  ensureDeviceFolder(): Promise<PhotoDeviceInfo> {
    if (this.pendingDeviceFolder) {
      return this.pendingDeviceFolder;
    }
    this.pendingDeviceFolder = this.resolveDeviceFolder().finally(() => {
      this.pendingDeviceFolder = null;
    });
    return this.pendingDeviceFolder;
  }

  /**
   * Resolves the device folder: reuses a stored identity valid for the current account
   * if one exists and still exists on the backend, otherwise creates a new folder.
   * Throws without creating anything when the account or the stored identity cannot be read.
   *
   * @returns The resolved device folder info.
   */
  private async resolveDeviceFolder(): Promise<PhotoDeviceInfo> {
    const currentEmail = (await asyncStorageService.getUser())?.email;
    if (!currentEmail) {
      throw new PhotoDeviceAccountUnavailableError();
    }
    const currentModel = getDisplayName();
    logger.info(TAG, `Resolving device folder for email=${currentEmail} model="${currentModel}"`);

    const deviceIdentity = await photoDeviceIdentityStore.getValidFor(currentEmail, currentModel);
    if (deviceIdentity) {
      const reused = await this.tryReuseCandidate(deviceIdentity.deviceId, currentEmail, currentModel);
      if (reused) {
        return reused;
      }
    } else {
      logger.info(TAG, 'No stored identity to reuse — creating device folder from scratch');
    }

    const uniqueId = await getDeviceUniqueId();
    const deviceKey = buildDeviceKey(uniqueId);
    try {
      const createdDevice = await photosDeviceService.createDevice(deviceKey);
      await this.persistIdentity(createdDevice.uuid, currentEmail, currentModel);
      logger.info(
        TAG,
        `Created device folder uuid=${createdDevice.uuid} key="${createdDevice.plainName}" bucket=${createdDevice.bucket}`,
      );
      return parseDeviceInfo(createdDevice);
    } catch (err) {
      if (err instanceof PhotoDeviceNameConflictError) {
        logger.info(TAG, `Device key "${deviceKey}" already exists (409) — adopting by uniqueId`);
        const devices = await photosDeviceService.listDevices();
        const activeDevices = devices.filter((device) => device.status === 'EXISTS');
        const device =
          activeDevices.find((device) => device.plainName === deviceKey) ??
          activeDevices.find((device) => device.plainName.includes(uniqueId));
        if (device) {
          await this.persistIdentity(device.uuid, currentEmail, currentModel);
          logger.info(TAG, `Adopted device folder uuid=${device.uuid} bucket=${device.bucket}`);
          return parseDeviceInfo(device);
        }
      }
      throw err;
    }
  }

  /**
   * Attempts to reuse a candidate device folder uuid by checking it still exists on the
   * backend. On success, re-persists the identity for the current account. On a 403,
   * clears the stored identity for the current account.
   *
   * @param candidateUuid - Backend device folder uuid to verify and reuse.
   * @param currentEmail - Email of the currently logged-in account.
   * @param currentModel - Display name of the current device, or null if unknown.
   * @returns The reused device folder info, or null if the candidate can't be reused.
   */
  private async tryReuseCandidate(
    candidateUuid: string,
    currentEmail: string,
    currentModel: string | null,
  ): Promise<PhotoDeviceInfo | null> {
    try {
      const existingDevice = await photosDeviceService.getDevice(candidateUuid);
      if (existingDevice?.status === 'EXISTS') {
        await this.persistIdentity(existingDevice.uuid, currentEmail, currentModel);
        await storeDeviceKeyFromFolderName(existingDevice.plainName);
        logger.info(
          TAG,
          `Reusing device folder uuid=${existingDevice.uuid} key="${existingDevice.plainName}" bucket=${existingDevice.bucket}`,
        );
        return parseDeviceInfo(existingDevice);
      }
      logger.warn(TAG, `Candidate uuid=${candidateUuid} not found or DELETED — recreating by key`);
      return null;
    } catch (err) {
      if (err instanceof AxiosResponseError && err.status === HTTP_FORBIDDEN) {
        logger.warn(TAG, `getDevice 403 for uuid=${candidateUuid} — device belongs to another account, clearing`);
        await photoDeviceIdentityStore.clearAccount(currentEmail);
        return null;
      }
      throw err;
    }
  }

  /**
   * Saves the identity binding this device folder to the current account.
   *
   * @param deviceId - Backend device folder uuid to persist.
   * @param currentEmail - Email of the currently logged-in account.
   * @param currentModel - Display name of the current device, or null if unknown.
   * @returns A promise that resolves once the identity has been persisted.
   */
  private async persistIdentity(deviceId: string, currentEmail: string, currentModel: string | null): Promise<void> {
    await photoDeviceIdentityStore.save({ deviceId, email: currentEmail, model: currentModel ?? '' });
  }
}

export const PhotoDeviceManager = new PhotoDeviceManagerService();
