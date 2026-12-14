import { logger } from '@internxt-mobile/services/common';
import { driveFileService } from '@internxt-mobile/services/drive/file';
import { useCallback, useEffect, useRef, useState } from 'react';
import { photosLocalDB } from 'src/services/photos/database/photosLocalDB';
import { useAppSelector } from 'src/store/hooks';
import { cloudThumbnailQueue } from 'src/services/photos/cloudThumbnailQueue';
import { ThumbnailRequestCancelledError } from 'src/services/photos/errors';
import { CloudPhotoItem } from '../types';

export const THUMBNAIL_REQUEST_SETTLE_MS = 200;

export const useCloudThumbnail = (item: CloudPhotoItem): { uri: string | null; onImageError: () => void } => {
  const [localPath, setLocalPath] = useState<string | null>(item.thumbnailPath);
  const [retryCount, setRetryCount] = useState(0);
  const user = useAppSelector((state) => state.auth.user);
  const userRef = useRef(user);
  userRef.current = user;

  // The effect below also runs on retryCount, so id and path changes are tracked explicitly to tell
  // a recycle or a backfill apart from a retry.
  const lastItemIdRef = useRef(item.id);
  const lastThumbnailPathPropRef = useRef(item.thumbnailPath);

  const onImageError = useCallback(() => {
    photosLocalDB.setCloudThumbnailPath(item.id, null);
    setLocalPath(null);
    setRetryCount((c) => c + 1);
  }, [item.id]);

  useEffect(() => {
    const hasItemIdChanged = lastItemIdRef.current !== item.id;
    const hasPersistedPathChanged = lastThumbnailPathPropRef.current !== item.thumbnailPath;
    lastItemIdRef.current = item.id;
    lastThumbnailPathPropRef.current = item.thumbnailPath;

    if (hasItemIdChanged || hasPersistedPathChanged) {
      setLocalPath(item.thumbnailPath);
    }

    // retryCount belongs to the cell, which FlashList recycles across items, so it only counts as a
    // retry for the item that actually failed — otherwise one failed image would make every later
    // item in that cell refetch a thumbnail it already has on disk.
    const isRetry = retryCount > 0 && !hasItemIdChanged;
    if (!isRetry && item.thumbnailPath) {
      return;
    }

    const thumbnailBucketId = item.thumbnailBucketId;
    const thumbnailBucketFile = item.thumbnailBucketFile;
    const currentUser = userRef.current;
    if (!thumbnailBucketId || !thumbnailBucketFile || !currentUser) {
      return;
    }

    let cancelled = false;
    let cancelRequest: (() => void) | undefined;

    const fetchThumbnail = async () => {
      const request = cloudThumbnailQueue.enqueue(() =>
        driveFileService.getThumbnail(
          {
            bucketId: thumbnailBucketId,
            bucketFile: thumbnailBucketFile,
            bucket_id: thumbnailBucketId,
            bucket_file: thumbnailBucketFile,
            type: item.thumbnailType ?? 'jpg',
          },
          currentUser,
        ),
      );
      cancelRequest = request.cancel;
      try {
        const result = await request.promise;
        if (cancelled) {
          return;
        }
        setLocalPath(result.uri);
        photosLocalDB.setCloudThumbnailPath(item.id, result.uri);
      } catch (error) {
        if (error instanceof ThumbnailRequestCancelledError) {
          return;
        }
        logger.error(`[useCloudThumbnail] Failed to fetch thumbnail for cloud photo ${item.id}: ${error}`);
      }
    };

    const settleTimer = setTimeout(fetchThumbnail, THUMBNAIL_REQUEST_SETTLE_MS);

    return () => {
      cancelled = true;
      clearTimeout(settleTimer);
      cancelRequest?.();
    };
  }, [item.id, item.thumbnailPath, retryCount]);

  return { uri: localPath, onImageError };
};
