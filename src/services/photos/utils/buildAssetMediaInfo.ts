import * as MediaLibrary from 'expo-media-library/legacy';
import { AssetMediaInfo } from '../database/photosLocalDB';

export const buildAssetMediaInfo = (asset: MediaLibrary.Asset, isBurst: boolean): AssetMediaInfo => ({
  fileName: asset.filename,
  creationTime: asset.creationTime,
  width: asset.width,
  height: asset.height,
  duration: asset.duration,
  mediaType: asset.mediaType,
  isLivePhoto: asset.mediaSubtypes?.includes('livePhoto') ?? false,
  isBurst,
});
