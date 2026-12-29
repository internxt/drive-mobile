export class SavePermissionDeniedError extends Error {
  constructor() {
    super('Media library permission not granted');
    this.name = 'SavePermissionDeniedError';
  }
}

export class FileAlreadyExistsError extends Error {
  constructor(
    fileName: string,
    public readonly existingUuid: string,
    public readonly folderUuid?: string,
  ) {
    super(`File already exists in Drive: ${fileName}`);
    this.name = 'FileAlreadyExistsError';
  }
}

/** A failed upload to the bucket, with the HTTP status of the original error when it had one. */
export class BucketUploadError extends Error {
  constructor(
    fileName: string,
    reason: string,
    public readonly status?: number,
  ) {
    super(`Bucket upload failed for ${fileName}: ${reason}`);
    this.name = 'BucketUploadError';
  }
}

export class PhotoDeviceNameConflictError extends Error {
  constructor(deviceName: string) {
    super(`A photos device folder with name "${deviceName}" already exists`);
    this.name = 'PhotoDeviceNameConflictError';
  }
}

export class PhotoDeviceAccountUnavailableError extends Error {
  constructor() {
    super('The current account could not be read, so its photos device folder cannot be resolved');
    this.name = 'PhotoDeviceAccountUnavailableError';
  }
}

export class PhotosLocalDbNotReadyError extends Error {
  constructor() {
    super('The photos local database could not be prepared to look for new photos');
    this.name = 'PhotosLocalDbNotReadyError';
  }
}

export class PhotoDeviceListTimeoutError extends Error {
  constructor() {
    super('The photos device list did not arrive in time');
    this.name = 'PhotoDeviceListTimeoutError';
  }
}

export class PhotosDatabaseClosedError extends Error {
  constructor() {
    super('The photos database is closed');
    this.name = 'PhotosDatabaseClosedError';
  }
}

export class ThumbnailRequestCancelledError extends Error {
  constructor() {
    super('Thumbnail request cancelled before it started');
    this.name = 'ThumbnailRequestCancelledError';
  }
}
