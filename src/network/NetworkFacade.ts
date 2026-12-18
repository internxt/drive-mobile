import * as RNFS from '@dr.pogodin/react-native-fs';
import { logger } from '@internxt-mobile/services/common';
import { decryptFile, encryptFile, encryptFileToChunks, joinFiles } from '@internxt/rn-crypto';
import { ALGORITHMS, Network } from '@internxt/sdk/dist/network';
import { downloadFile } from '@internxt/sdk/dist/network/download';
import { BinaryData, Crypto } from '@internxt/sdk/dist/network/types';
import { uploadFile, uploadMultipartFile } from '@internxt/sdk/dist/network/upload';
import * as bip39 from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { Platform } from 'react-native';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { randomBytes } from 'react-native-crypto';
import uuid from 'react-native-uuid';
import { AbortError } from './errors';

import drive from '@internxt-mobile/services/drive';
import pLimit, { LimitFunction } from 'p-limit';
import { ripemd160 } from '../@inxt-js/lib/crypto';
import appService from '../services/AppService';
import { driveEvents } from '../services/drive/events';
import fileSystemService from '../services/FileSystemService';
import { Abortable } from '../types';
import { generateFileKey } from './crypto';
import { EncryptedFileDownloadedParams } from './download';
import { downloadChunkWithRetry } from './downloadChunk';
import { wrapNativeCryptoError } from './nativeCryptoError';
import { getAuthFromCredentials, NetworkCredentials } from './requests';

const getCaseInsensitiveHeader = (headers: Record<string, string>, name: string): string | undefined => {
  const key = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : undefined;
};

interface UploadMultipartOptions {
  partSize: number;
  uploadingCallback?: (progress: number) => void;
  abortController?: AbortSignal;
  continueUploadOptions?: {
    taskId: string;
  };
}

interface PartInfo {
  PartNumber: number;
  ETag: string;
}

type EncryptFileFunction = (algorithm: string, key: BinaryData, iv: BinaryData) => Promise<void>;

export interface DownloadFileParams {
  toPath: string;
  downloadProgressCallback: (progress: number, bytesReceived: number, totalBytes: number) => void;
  decryptionProgressCallback: (progress: number) => void;
  onEncryptedFileDownloaded?: ({ path, name }: EncryptedFileDownloadedParams) => Promise<void>;
  signal?: AbortSignal;
}

type UploadOptions = {
  progress?: (progress: number) => void;
};

export function getNetwork(apiUrl: string, creds: NetworkCredentials): NetworkFacade {
  const auth = getAuthFromCredentials(creds);

  return new NetworkFacade(
    Network.client(
      apiUrl,
      {
        clientName: appService.name,
        clientVersion: appService.version,
      },
      {
        bridgeUser: auth.username,
        userId: auth.password,
      },
    ),
  );
}

const MINIMUM_SIZE_FOR_ENCRYPTION_PROGRESS = 300 * 1024 * 1024;

export class NetworkFacade {
  private cryptoLib: Crypto;

  constructor(private network: Network) {
    this.cryptoLib = {
      algorithm: ALGORITHMS.AES256CTR,
      validateMnemonic: (mnemonic) => bip39.validateMnemonic(mnemonic, wordlist),
      generateFileKey: (mnemonic, bucketId, index) => {
        return generateFileKey(mnemonic, bucketId, index as Buffer);
      },
      randomBytes,
    };
  }

  async upload(
    bucketId: string,
    mnemonic: string,
    filePath: string,
    options: UploadOptions,
  ): Promise<[Promise<string>, Abortable]> {
    let currentProgress = 0;

    const maxEncryptProgress = 0.5;
    let fileHash: string;

    const updateProgress = (progress: number) => {
      currentProgress = progress;
      options.progress && options.progress(currentProgress);
    };
    const plainFilePath = filePath;

    const encryptedFilePath = fileSystemService.tmpFilePath(`${uuid.v4()}.enc`);
    const encryptFileFunction = Platform.OS === 'android' ? androidEncryptFileFromFs : iosEncryptFileFromFs;
    const stat = await RNFS.stat(plainFilePath);
    const fileSize = stat.size;
    const shouldEnableEncryptionProgress = fileSize >= MINIMUM_SIZE_FOR_ENCRYPTION_PROGRESS;

    let activeFetchTask: ReturnType<typeof ReactNativeBlobUtil.fetch> | null = null;
    let aborted = false;

    const uploadFilePromise = uploadFile(
      this.network,
      this.cryptoLib,
      bucketId,
      mnemonic,
      fileSize,
      async (algorithm, key, iv) => {
        let interval: ReturnType<typeof setInterval> | null = null;
        if (shouldEnableEncryptionProgress)
          // TODO: Use real progress passing a callback to the native module
          interval = setInterval(() => {
            currentProgress += 0.001;
            if (currentProgress <= maxEncryptProgress) {
              updateProgress(currentProgress);
            } else if (interval !== null) {
              clearInterval(interval);
            }
          }, 100);

        await encryptFileFunction(plainFilePath, encryptedFilePath, key as Buffer, iv as Buffer);
        // Clear the encrypt progress
        if (interval !== null) {
          interval !== null && clearInterval(interval);
          updateProgress(maxEncryptProgress);
        }
        fileHash = ripemd160(Buffer.from(await RNFS.hash(encryptedFilePath, 'sha256'), 'hex')).toString('hex');
      },
      async (url: string) => {
        if (aborted) throw new AbortError();

        const fetchTask = ReactNativeBlobUtil.fetch(
          'PUT',
          url,
          {
            'Content-Type': 'application/octet-stream',
          },
          ReactNativeBlobUtil.wrap(encryptedFilePath),
        ).uploadProgress({ interval: 150 }, (bytesSent, totalBytes) => {
          // From 0 to 1
          const uploadProgress = bytesSent / totalBytes;

          if (shouldEnableEncryptionProgress) {
            updateProgress(maxEncryptProgress + uploadProgress * maxEncryptProgress);
          } else {
            updateProgress(uploadProgress);
          }
        });

        activeFetchTask = fetchTask;
        try {
          await fetchTask;
        } finally {
          activeFetchTask = null;
        }

        return fileHash;
      },
    );

    const cleanup = async () => {
      const exists = await fileSystemService.exists(encryptedFilePath);
      // Remove the encrypted version
      exists && (await fileSystemService.unlink(encryptedFilePath));
    };

    const wrapUploadWithCleanup = async () => {
      try {
        const fileId = await uploadFilePromise;
        return fileId;
      } finally {
        // Cleanup always even if the upload fails
        await cleanup();
      }
    };

    const abortable: Abortable = () => {
      aborted = true;
      activeFetchTask?.cancel?.();
    };

    return [wrapUploadWithCleanup(), abortable];
  }

  async uploadMultipart(
    bucketId: string,
    mnemonic: string,
    filePath: string,
    options: UploadMultipartOptions,
  ): Promise<string> {
    const CONCURRENT_UPLOADS = 6;
    const limit = pLimit(CONCURRENT_UPLOADS);
    const activeFetchTasks = new Set<ReturnType<typeof ReactNativeBlobUtil.fetch>>();
    let aborted = false;

    const abortHandler = () => {
      aborted = true;
      limit.clearQueue();
      activeFetchTasks.forEach((t) => t.cancel?.());
      activeFetchTasks.clear();
    };

    if (options.abortController) {
      if (options.abortController.aborted) {
        abortHandler();
      } else {
        options.abortController.addEventListener('abort', abortHandler, { once: true });
      }
    }

    const uploadState = {
      partsUploadedBytes: {} as Record<number, number>,
      fileParts: [] as PartInfo[],
      fileHash: '',
    };

    const fileInfo = await this.getFileInfo(filePath, options.partSize);
    const encryptedPartPaths = this.createEncryptedPartPaths(fileInfo.parts);
    const abortCtx = { isAborted: () => aborted, activeFetchTasks };
    const uploadMultipart = async (urls: string[]) => {
      await this.processUploadParts(urls, encryptedPartPaths, uploadState, limit, fileInfo.size, options, abortCtx);
      uploadState.fileHash = await this.calculateFileHash(encryptedPartPaths);

      return {
        hash: uploadState.fileHash,
        parts: uploadState.fileParts.sort((a, b) => a.PartNumber - b.PartNumber),
      };
    };
    try {
      return await uploadMultipartFile(
        this.network,
        this.cryptoLib,
        bucketId,
        mnemonic,
        fileInfo.size,
        this.createEncryptFunction(filePath, encryptedPartPaths, options.partSize),
        uploadMultipart,
        options.abortController,
        fileInfo.parts,
      );
    } finally {
      await this.cleanupEncryptedFiles(encryptedPartPaths);
      options.abortController?.removeEventListener('abort', abortHandler);
    }
  }

  private async getFileInfo(filePath: string, partSize: number) {
    const stat = await RNFS.stat(filePath);
    return {
      size: stat.size,
      parts: Math.ceil(stat.size / partSize),
    };
  }

  private createEncryptedPartPaths(parts: number): string[] {
    const uploadId = uuid.v4();
    return Array.from({ length: parts }, (_, index) => `${RNFS.TemporaryDirectoryPath}/encrypted_${uploadId}_${index}`);
  }

  private createEncryptFunction(filePath: string, encryptedPaths: string[], partSize: number): EncryptFileFunction {
    return async (_, key, iv) => {
      return new Promise((resolve, reject) => {
        encryptFileToChunks(
          filePath,
          encryptedPaths,
          (key as Buffer).toString('hex'),
          (iv as Buffer).toString('hex'),
          partSize,
          (error: unknown) => (error ? reject(wrapNativeCryptoError(error)) : resolve()),
        );
      });
    };
  }

  private async processUploadParts(
    urls: string[],
    encryptedPaths: string[],
    uploadState: {
      partsUploadedBytes: Record<number, number>;
      fileParts: PartInfo[];
      fileHash: string;
    },
    limit: LimitFunction,
    fileSize: number,
    options: UploadMultipartOptions,
    abortCtx: { isAborted: () => boolean; activeFetchTasks: Set<ReturnType<typeof ReactNativeBlobUtil.fetch>> },
  ): Promise<void> {
    const uploadWithRetry = async (path: string, url: string, index: number): Promise<PartInfo> => {
      try {
        return await this.uploadPart(
          url,
          path,
          index,
          uploadState.partsUploadedBytes,
          fileSize,
          options.uploadingCallback,
          abortCtx,
        );
      } catch (error) {
        if ((error as Error)?.name === AbortError.errorName) throw error;
        logger.error(`First attempt failed for part ${index + 1}, retrying...`);
        try {
          return await this.uploadPart(
            url,
            path,
            index,
            uploadState.partsUploadedBytes,
            fileSize,
            options.uploadingCallback,
            abortCtx,
          );
        } catch (retryError) {
          logger.error(`Retry failed for part ${index + 1}`);
          throw retryError;
        }
      }
    };

    const uploadTasks = encryptedPaths.map((path, index) =>
      limit(async () => {
        const partInfo = await uploadWithRetry(path, urls[index], index);
        uploadState.fileParts.push(partInfo);
        return partInfo;
      }),
    );

    await Promise.all(uploadTasks);
  }

  private async uploadPart(
    url: string,
    encryptedPartPath: string,
    index: number,
    partsUploadedBytes: Record<number, number>,
    fileSize: number,
    progressCallback?: (progress: number) => void,
    abortCtx?: { isAborted: () => boolean; activeFetchTasks: Set<ReturnType<typeof ReactNativeBlobUtil.fetch>> },
  ): Promise<PartInfo> {
    if (abortCtx?.isAborted()) throw new AbortError();

    const fetchTask = ReactNativeBlobUtil.fetch(
      'PUT',
      url,
      { 'Content-Type': 'application/octet-stream' },
      ReactNativeBlobUtil.wrap(encryptedPartPath),
    ).uploadProgress({ interval: 150 }, (sent: number) => {
      this.updateUploadProgress(index, parseInt(sent.toString()), partsUploadedBytes, fileSize, progressCallback);
    });

    abortCtx?.activeFetchTasks.add(fetchTask);
    try {
      const response = await fetchTask;
      const etag = getCaseInsensitiveHeader(response.info().headers, 'etag');
      if (!etag) throw new Error('Missing ETag in upload response');

      return {
        PartNumber: index + 1,
        ETag: etag,
      };
    } catch (error) {
      if (abortCtx?.isAborted()) throw new AbortError();
      logger.error(`Error uploading part ${index + 1}:`, error);
      throw error;
    } finally {
      abortCtx?.activeFetchTasks.delete(fetchTask);
    }
  }

  private updateUploadProgress(
    partId: number,
    uploadedBytes: number,
    partsUploadedBytes: Record<number, number>,
    fileSize: number,
    progressCallback?: (progress: number) => void,
  ): void {
    partsUploadedBytes[partId] = uploadedBytes;
    const totalUploaded = Object.values(partsUploadedBytes).reduce((a, p) => a + p, 0);
    progressCallback?.(totalUploaded / fileSize);
  }

  private async calculateFileHash(encryptedPaths: string[]): Promise<string> {
    const allPartsHash = await Promise.all(encryptedPaths.map((path) => RNFS.hash(path, 'sha256')));
    return ripemd160(Buffer.from(allPartsHash.join(''), 'hex')).toString('hex');
  }

  private async cleanupEncryptedFiles(paths: string[]): Promise<void> {
    await Promise.all(
      paths.map(async (path) => {
        const exists = await fileSystemService.exists(path);
        if (exists) {
          await fileSystemService.unlink(path);
        }
      }),
    );
  }

  download(fileId: string, bucketId: string, mnemonic: string, params: DownloadFileParams): [Promise<void>, Abortable] {
    if (!fileId) {
      throw new Error('Missing file id in download');
    }

    if (!bucketId) {
      throw new Error('Missing bucket id in download');
    }

    if (!mnemonic) {
      throw new Error('Missing mnemonic in download');
    }

    let downloadJob: { jobId: number; promise: Promise<RNFS.DownloadResultT> };
    let expectedFileHash: string;

    const decryptFileFromFs: DecryptFileFromFsFunction =
      Platform.OS === 'android' ? androidDecryptFileFromFs : iosDecryptFileFromFs;

    let encryptedFileURI: string | undefined;

    const encryptedFileName = `${fileId}.enc`;
    let encryptedFileIsCached = false;
    let totalBytes = 0;
    const downloadPromise = downloadFile(
      fileId,
      bucketId,
      mnemonic,
      this.network,
      this.cryptoLib,
      Buffer.from,
      async (downloadables) => {
        /**
         * TODO make this product agnostic, right now we
         * use the Drive FileCacheManager, but Photos
         * uses this download function too, is not a problem
         * since the fileID is an unique key, but we should
         * improve this
         */
        const { isCached, path } = await drive.cache.isCached(encryptedFileName);

        if (isCached) {
          encryptedFileIsCached = true;
          encryptedFileURI = path;
        } else {
          encryptedFileURI = fileSystemService.tmpFilePath(encryptedFileName);
          // Create an empty file so RNFS can write to it directly
          await fileSystemService.createEmptyFile(encryptedFileURI);

          downloadJob = RNFS.downloadFile({
            fromUrl: downloadables[0].url,
            toFile: encryptedFileURI,
            discretionary: true,
            cacheable: false,
            progressDivider: 5,
            progressInterval: 150,
            begin: () => {
              params.downloadProgressCallback(0, 0, 0);
            },
            progress: (res) => {
              if (res.contentLength) {
                totalBytes = res.contentLength;
              }
              params.downloadProgressCallback(
                res.bytesWritten / res.contentLength,
                res.bytesWritten,
                res.contentLength,
              );
            },
          });

          driveEvents.setJobId(downloadJob.jobId);
          expectedFileHash = downloadables[0].hash;
        }
      },
      async (_, key, iv) => {
        if (!encryptedFileURI) throw new Error('No encrypted file URI found');

        // Maybe we should save the expected hash and compare even if the file is cached
        if (!encryptedFileIsCached) {
          await downloadJob.promise;
          const sha256Hash = await RNFS.hash(encryptedFileURI, 'sha256');
          const receivedFileHash = ripemd160(Buffer.from(sha256Hash, 'hex')).toString('hex');

          if (receivedFileHash !== expectedFileHash) {
            throw new Error('Hash mismatch');
          }
        }

        params.downloadProgressCallback(1, totalBytes, totalBytes);

        // The encrypted file should exists at this path and has size, otherwise something went wrong
        const encryptedFileExists = await fileSystemService.fileExistsAndIsNotEmpty(encryptedFileURI);

        if (!encryptedFileExists) throw new Error('An error ocurred while downloading the file');

        await decryptFileFromFs(
          encryptedFileURI,
          params.toPath,
          key as Buffer,
          iv as Buffer,
          params.decryptionProgressCallback,
        );

        if (params.onEncryptedFileDownloaded) {
          await params.onEncryptedFileDownloaded({
            path: encryptedFileURI,
            name: encryptedFileName,
          });
        }

        params.decryptionProgressCallback(1);
      },
    );

    const cleanup = async () => {
      if (!encryptedFileURI) return;
      const exists = await fileSystemService.exists(encryptedFileURI);
      // Remove the encrypted version
      exists && (await fileSystemService.unlink(encryptedFileURI));
    };

    const wrapDownloadWithCleanup = async () => {
      try {
        const fileId = await downloadPromise;
        return fileId;
      } catch (err) {
        // If the "download" failed and the file is cached, remove the cached file
        if (encryptedFileIsCached) {
          await drive.cache.removeCachedFile(encryptedFileName);
        }
        throw err;
      } finally {
        // Cleanup always even if the download fails
        await cleanup();
      }
    };

    return [wrapDownloadWithCleanup(), () => RNFS.stopDownload(downloadJob.jobId)];
  }

  downloadMultipart(
    fileId: string,
    bucketId: string,
    mnemonic: string,
    params: DownloadFileParams,
    fileSize: number,
  ): [Promise<void>, Abortable] {
    if (!fileId) {
      throw new Error('Download error code 1');
    }

    if (!bucketId) {
      throw new Error('Download error code 2');
    }

    if (!mnemonic) {
      throw new Error('Download error code 3');
    }

    let isAborting = false;
    const CONCURRENT_DOWNLOADS = Platform.OS === 'android' ? 3 : 6;
    const limit = pLimit(CONCURRENT_DOWNLOADS);

    const downloadJobs: {
      [key: number]: {
        jobId: number;
        bytesWritten: number;
      };
    } = {};
    const chunkDownloadsAbortController = new AbortController();

    const stopChunkDownloads = () => Object.values(downloadJobs).forEach((job) => RNFS.stopDownload(job.jobId));

    let expectedFileHash: string;

    const decryptFileFromFs: DecryptFileFromFsFunction =
      Platform.OS === 'android' ? androidDecryptFileFromFs : iosDecryptFileFromFs;

    let encryptedFileURI: string | undefined;
    const encryptedFileName = `${fileId}.enc`;
    let encryptedFileIsCached = false;

    let chunkFiles: string[] = [];

    const isDownloadAborted = () => isAborting || !!params.signal?.aborted;

    const throwIfAborted = () => {
      if (isDownloadAborted()) {
        throw new Error('Download aborted');
      }
    };

    const cleanupChunks = async () => {
      if (chunkFiles.length > 0) {
        await Promise.all(chunkFiles.map((file) => fileSystemService.deleteFile([file])));
        chunkFiles = [];
      }
    };

    const abortDownload = async () => {
      if (isAborting) return;
      isAborting = true;
      chunkDownloadsAbortController.abort();

      try {
        stopChunkDownloads();

        await cleanupChunks();

        if (encryptedFileURI && !encryptedFileIsCached) {
          const exists = await fileSystemService.exists(encryptedFileURI);
          if (exists) {
            await fileSystemService.unlink(encryptedFileURI);
          }
        }
      } catch (error) {
        logger.error('Error during abort cleanup:', JSON.stringify(error));
      }
    };

    const cleanupExistingChunks = async (encFileName: string) => {
      try {
        const tmpDir = fileSystemService.getTemporaryDir();
        const files = await RNFS.readDir(tmpDir);
        const chunkPattern = new RegExp(`${encFileName}\\-chunk-\\d+$`);

        const existingChunks = files.filter((file) => chunkPattern.test(file.name));
        if (existingChunks.length > 0) {
          await Promise.all(existingChunks.map((file) => fileSystemService.deleteFile([file.path])));
        }
      } catch (error) {
        logger.error('Error cleaning up existing chunks:', JSON.stringify(error));
      }
    };

    if (params.signal) {
      params.signal.addEventListener('abort', abortDownload);
    }

    const downloadChunk = async (
      url: string,
      range: { start: number; end: number },
      chunkIndex: number,
    ): Promise<string> => {
      throwIfAborted();

      const chunkFileName = `${encryptedFileName}-chunk-${chunkIndex + 1}`;
      const chunkFileURI = fileSystemService.tmpFilePath(chunkFileName);
      chunkFiles.push(chunkFileURI);

      await fileSystemService.createEmptyFile(chunkFileURI);
      if (isDownloadAborted()) {
        await fileSystemService.deleteFile([chunkFileURI]);
        throwIfAborted();
      }

      downloadJobs[chunkIndex] = {
        jobId: -1,
        bytesWritten: 0,
      };

      try {
        await downloadChunkWithRetry({
          url,
          range,
          toFile: chunkFileURI,
          signal: chunkDownloadsAbortController.signal,
          onJobStarted: (jobId) => {
            downloadJobs[chunkIndex].jobId = jobId;
            downloadJobs[chunkIndex].bytesWritten = 0;
            driveEvents.setJobId(jobId);
          },
          onProgress: (bytesWritten) => {
            if (Platform.OS === 'android') {
              downloadJobs[chunkIndex].bytesWritten = bytesWritten;

              const currentTotalBytes = Object.values(downloadJobs).reduce((acc, job) => {
                return acc + job.bytesWritten;
              }, 0);
              params.downloadProgressCallback(currentTotalBytes / fileSize, currentTotalBytes, fileSize);
            }
          },
        });

        if (Platform.OS === 'ios') {
          downloadJobs[chunkIndex].bytesWritten = range.end - range.start;
          const currentTotalBytes = Object.values(downloadJobs).reduce((acc, job) => acc + job.bytesWritten, 0);
          const normalizedProgress = Math.min(currentTotalBytes, fileSize);
          params.downloadProgressCallback(normalizedProgress / fileSize, normalizedProgress, fileSize);
        }
        return chunkFileURI;
      } catch (error) {
        await fileSystemService.deleteFile([chunkFileURI]);
        throw error;
      }
    };

    const downloadPromise = downloadFile(
      fileId,
      bucketId,
      mnemonic,
      this.network,
      this.cryptoLib,
      Buffer.from,
      async (downloadables) => {
        const MEGA_BYTE = 1 * 1024 * 1024;

        const { isCached, path } = await drive.cache.isCached(encryptedFileName);
        throwIfAborted();

        if (isCached) {
          encryptedFileIsCached = true;
          encryptedFileURI = path;
        } else {
          await cleanupExistingChunks(encryptedFileName);

          // temporary workaround to display the progress of the download more continuously in iOS
          const downloadChunkSize = Platform.OS === 'android' ? 100 * MEGA_BYTE : 25 * MEGA_BYTE;
          const ranges: { start: number; end: number }[] = [];

          for (let start = 0; start < fileSize; start += downloadChunkSize) {
            const end = Math.min(start + downloadChunkSize - 1, fileSize - 1);
            ranges.push({ start, end });
          }

          params.downloadProgressCallback(0, 0, 0);

          try {
            const downloadTasks = ranges.map((range, index) =>
              limit(() => downloadChunk(downloadables[0].url, range, index)),
            );

            await Promise.all(downloadTasks);
          } catch (error) {
            limit.clearQueue();
            if (!isAborting) {
              chunkDownloadsAbortController.abort();
              stopChunkDownloads();
            }
            await cleanupChunks();
            if (isAborting) {
              throw new Error('Download aborted');
            }
            throw error;
          }

          expectedFileHash = downloadables[0].hash;
          encryptedFileURI = fileSystemService.tmpFilePath(encryptedFileName);

          joinFiles(chunkFiles, encryptedFileURI, async (error) => {
            if (error) {
              logger.error('Error on joinFiles in download function:', JSON.stringify(error));
              throw error;
            }

            await cleanupChunks();
          });
        }
      },
      async (_, key, iv) => {
        if (!encryptedFileURI) throw new Error('No encrypted file URI found');
        throwIfAborted();
        // commented because it is giving errors, we should check if it is necessary
        // Maybe we should save the expected hash and compare even if the file is cached
        // if (!encryptedFileIsCached) {
        //   await downloadJob.promise;
        //   const sha256Hash = await RNFS.hash(encryptedFileURI, 'sha256');
        //   const receivedFileHash = ripemd160(Buffer.from(sha256Hash, 'hex')).toString('hex');

        //   if (receivedFileHash !== expectedFileHash) {
        //     throw new Error('Hash mismatch');
        //   }
        // }

        params.downloadProgressCallback(1, fileSize, fileSize);

        await decryptFileFromFs(
          encryptedFileURI,
          params.toPath,
          key as Buffer,
          iv as Buffer,
          params.decryptionProgressCallback,
        );

        if (params.onEncryptedFileDownloaded) {
          await params.onEncryptedFileDownloaded({
            path: encryptedFileURI,
            name: encryptedFileName,
          });
        }

        params.decryptionProgressCallback(1);
      },
    );

    const cleanup = async () => {
      if (!encryptedFileURI) return;
      const exists = await fileSystemService.exists(encryptedFileURI);
      // Remove the encrypted version
      exists && (await fileSystemService.unlink(encryptedFileURI));
    };

    const wrapDownloadWithCleanup = async () => {
      try {
        const fileId = await downloadPromise;
        return fileId;
      } catch (err) {
        // If the "download" failed and the file is cached, remove the cached file
        if (encryptedFileIsCached) {
          await drive.cache.removeCachedFile(encryptedFileName);
        }
        throw err;
      } finally {
        // Cleanup always even if the download fails
        await cleanup();
      }
    };

    return [wrapDownloadWithCleanup(), abortDownload];
  }
}

type DecryptFileFromFsFunction = (
  originPath: string,
  destinationPath: string,
  key: Buffer,
  iv: Buffer,
  progress?: (progress: number) => void,
) => Promise<void>;

const androidDecryptFileFromFs: DecryptFileFromFsFunction = (
  originPath: string,
  destinationPath: string,
  key: Buffer,
  iv: Buffer,
) => {
  return new Promise((resolve, reject) => {
    decryptFile(originPath, destinationPath, key.toString('hex'), iv.toString('hex'), (err) => {
      if (err) {
        reject(wrapNativeCryptoError(err));
      } else resolve();
    });
  });
};

const iosDecryptFileFromFs: DecryptFileFromFsFunction = (
  originPath: string,
  destinationPath: string,
  key: Buffer,
  iv: Buffer,
) => {
  return new Promise((resolve, reject) => {
    decryptFile(originPath, destinationPath, key.toString('hex'), iv.toString('hex'), async (err) => {
      if (err) {
        reject(wrapNativeCryptoError(err));
      } else {
        resolve();
      }
    });
  });
};

type EncryptFileFromFsFunction = (
  plainFilePath: string,
  encryptedFilePath: string,
  key: Buffer,
  iv: Buffer,
  progress?: (progress: number) => void,
) => Promise<void>;

const androidEncryptFileFromFs: EncryptFileFromFsFunction = (
  plainFilePath: string,
  encryptedFilePath: string,
  key: Buffer,
  iv: Buffer,
): Promise<void> => {
  return new Promise((resolve, reject) => {
    encryptFile(plainFilePath, encryptedFilePath, key.toString('hex'), iv.toString('hex'), (err) => {
      if (err) {
        reject(wrapNativeCryptoError(err));
      } else {
        resolve();
      }
    });
  });
};

const iosEncryptFileFromFs: EncryptFileFromFsFunction = async (
  plainFilePath: string,
  encryptedFilePath: string,
  key: Buffer,
  iv: Buffer,
): Promise<void> => {
  return new Promise((resolve, reject) => {
    encryptFile(plainFilePath, encryptedFilePath, key.toString('hex'), iv.toString('hex'), (err) => {
      if (err) {
        reject(wrapNativeCryptoError(err));
      } else {
        resolve();
      }
    });
  });
};
