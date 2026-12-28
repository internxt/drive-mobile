#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(PHAssetExport, NSObject)

RCT_EXTERN_METHOD(
  exportAsset:(NSString *)localIdentifier
  resolver:(RCTPromiseResolveBlock)resolver
  rejecter:(RCTPromiseRejectBlock)rejecter
)

RCT_EXTERN_METHOD(
  downloadOriginal:(NSString *)localIdentifier
  resolver:(RCTPromiseResolveBlock)resolver
  rejecter:(RCTPromiseRejectBlock)rejecter
)

RCT_EXTERN_METHOD(
  exportLivePhotoComponents:(NSString *)localIdentifier
  isNetworkAccessAllowed:(BOOL)isNetworkAccessAllowed
  resolver:(RCTPromiseResolveBlock)resolver
  rejecter:(RCTPromiseRejectBlock)rejecter
)

RCT_EXTERN_METHOD(
  saveLivePhoto:(NSString *)photoPath
  videoPath:(NSString *)videoPath
  resolver:(RCTPromiseResolveBlock)resolver
  rejecter:(RCTPromiseRejectBlock)rejecter
)

@end

@interface RCT_EXTERN_MODULE(PhotoPicker, NSObject)

RCT_EXTERN_METHOD(
  pickAssets:(NSDictionary *)options
  resolver:(RCTPromiseResolveBlock)resolver
  rejecter:(RCTPromiseRejectBlock)rejecter
)

@end
