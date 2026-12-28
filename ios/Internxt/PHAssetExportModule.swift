import Foundation
import Photos
import PhotosUI
import React
import UIKit

/// Error codes shared with JS by the photo export modules.
enum PhotoExportErrorCode {
  static let networkAccessRequired = "NETWORK_ACCESS_REQUIRED"
  static let notEnoughSpace = "NOT_ENOUGH_SPACE"

  static func isNetworkAccessRequired(_ error: Error) -> Bool {
    (error as? PHPhotosError)?.code == .networkAccessRequired
  }

  /// Whether the error, or any error under it, says that the device has run out of storage.
  static func isNotEnoughSpace(_ error: Error) -> Bool {
    var currentError: NSError? = error as NSError
    while let nsError = currentError {
      if (nsError as? PHPhotosError)?.code == .notEnoughSpace
        || (nsError.domain == NSCocoaErrorDomain && nsError.code == NSFileWriteOutOfSpaceError)
        || (nsError.domain == NSPOSIXErrorDomain && nsError.code == Int(ENOSPC)) {
        return true
      }
      currentError = nsError.userInfo[NSUnderlyingErrorKey] as? NSError
    }
    return false
  }

  static func code(for error: Error, fallback: String) -> String {
    if isNetworkAccessRequired(error) {
      return networkAccessRequired
    }
    return isNotEnoughSpace(error) ? notEnoughSpace : fallback
  }
}

@objc(PHAssetExport)
class PHAssetExportModule: NSObject {

  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc func exportAsset(
    _ localIdentifier: String,
    resolver: @escaping RCTPromiseResolveBlock,
    rejecter: @escaping RCTPromiseRejectBlock
  ) {
    let assets = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil)
    guard let asset = assets.firstObject else {
      rejecter("NOT_FOUND", "PHAsset not found: \(localIdentifier)", nil)
      return
    }

    let resources = PHAssetResource.assetResources(for: asset)
    guard let resource = resources.first(where: {
      $0.type == .video || $0.type == .fullSizeVideo
    }) ?? resources.first else {
      rejecter("NO_RESOURCE", "No resource found for PHAsset: \(localIdentifier)", nil)
      return
    }

    let ext = (resource.originalFilename as NSString).pathExtension.lowercased()
    let dest = FileManager.default.temporaryDirectory
      .appendingPathComponent("\(UUID().uuidString).\(ext)")

    let options = PHAssetResourceRequestOptions()
    options.isNetworkAccessAllowed = true

    PHAssetResourceManager.default().writeData(for: resource, toFile: dest, options: options) { error in
      if let error = error {
        rejecter("EXPORT_FAILED", error.localizedDescription, error as NSError)
        return
      }
      let size = (try? (FileManager.default.attributesOfItem(atPath: dest.path)[.size] as? NSNumber)?.int64Value) ?? 0
      resolver([
        "uri": dest.absoluteString,
        "size": size,
        "fileName": resource.originalFilename,
      ])
    }
  }

  // Asks iOS to download the original of a photo or video from iCloud, and rejects with the reason when it can't.
  @objc func downloadOriginal(
    _ localIdentifier: String,
    resolver: @escaping RCTPromiseResolveBlock,
    rejecter: @escaping RCTPromiseRejectBlock
  ) {
    let assets = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil)
    guard let asset = assets.firstObject else {
      rejecter("NOT_FOUND", "PHAsset not found: \(localIdentifier)", nil)
      return
    }

    let settle = { (isDownloaded: Bool, error: Error?) in
      if isDownloaded {
        resolver(nil)
        return
      }
      guard let error = error else {
        rejecter("DOWNLOAD_FAILED", "iOS gave no reason", nil)
        return
      }
      let nsError = error as NSError
      rejecter(
        PhotoExportErrorCode.code(for: error, fallback: "DOWNLOAD_FAILED"),
        "\(nsError.domain) \(nsError.code): \(nsError.localizedDescription)",
        nsError
      )
    }

    if asset.mediaType == .video {
      let options = PHVideoRequestOptions()
      options.isNetworkAccessAllowed = true
      PHImageManager.default().requestAVAsset(forVideo: asset, options: options) { avAsset, _, info in
        settle(avAsset != nil, info?[PHImageErrorKey] as? Error)
      }
      return
    }

    let options = PHContentEditingInputRequestOptions()
    options.isNetworkAccessAllowed = true
    asset.requestContentEditingInput(with: options) { contentInput, info in
      settle(contentInput?.fullSizeImageURL != nil, info[PHContentEditingInputErrorKey] as? Error)
    }
  }

  // Exports both components of a Live Photo (photo + paired video) as raw resource bytes.
  // Using PHAssetResourceManager ensures original byte content (including Apple asset-identifier
  // metadata) is preserved, which is required to reconstruct the Live Photo pair on save.
  @objc func exportLivePhotoComponents(
    _ localIdentifier: String,
    isNetworkAccessAllowed: Bool,
    resolver: @escaping RCTPromiseResolveBlock,
    rejecter: @escaping RCTPromiseRejectBlock
  ) {
    let assets = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil)
    guard let asset = assets.firstObject else {
      rejecter("NOT_FOUND", "PHAsset not found: \(localIdentifier)", nil)
      return
    }

    guard asset.mediaSubtypes.contains(.photoLive) else {
      rejecter("NOT_LIVE_PHOTO", "PHAsset \(localIdentifier) is not a Live Photo", nil)
      return
    }

    let resources = PHAssetResource.assetResources(for: asset)

    // fullSize* is the current (edited) version; photo/pairedVideo are the original capture.
    guard let photoResource = resources.first(where: { $0.type == .fullSizePhoto })
            ?? resources.first(where: { $0.type == .photo }) else {
      rejecter("NO_PHOTO_RESOURCE", "No photo resource found for \(localIdentifier)", nil)
      return
    }

    guard let videoResource = resources.first(where: { $0.type == .fullSizePairedVideo })
            ?? resources.first(where: { $0.type == .pairedVideo }) else {
      rejecter("NO_VIDEO_RESOURCE", "No paired video resource found for \(localIdentifier)", nil)
      return
    }

    let options = PHAssetResourceRequestOptions()
    options.isNetworkAccessAllowed = isNetworkAccessAllowed

    let photoExt = (photoResource.originalFilename as NSString).pathExtension.lowercased()
    let photoDest = FileManager.default.temporaryDirectory
      .appendingPathComponent("\(UUID().uuidString).\(photoExt)")

    PHAssetResourceManager.default().writeData(for: photoResource, toFile: photoDest, options: options) { photoError in
      if let photoError = photoError {
        try? FileManager.default.removeItem(at: photoDest)
        rejecter(PhotoExportErrorCode.code(for: photoError, fallback: "PHOTO_EXPORT_FAILED"), photoError.localizedDescription, photoError as NSError)
        return
      }

      let videoExt = (videoResource.originalFilename as NSString).pathExtension.lowercased()
      let videoDest = FileManager.default.temporaryDirectory
        .appendingPathComponent("\(UUID().uuidString).\(videoExt)")

      PHAssetResourceManager.default().writeData(for: videoResource, toFile: videoDest, options: options) { videoError in
        if let videoError = videoError {
          // Clean up the already-written photo before rejecting
          try? FileManager.default.removeItem(at: photoDest)
          try? FileManager.default.removeItem(at: videoDest)
          rejecter(PhotoExportErrorCode.code(for: videoError, fallback: "VIDEO_EXPORT_FAILED"), videoError.localizedDescription, videoError as NSError)
          return
        }

        let photoSize = (try? (FileManager.default.attributesOfItem(atPath: photoDest.path)[.size] as? NSNumber)?.int64Value) ?? 0
        let videoSize = (try? (FileManager.default.attributesOfItem(atPath: videoDest.path)[.size] as? NSNumber)?.int64Value) ?? 0

        resolver([
          "photo": [
            "uri": photoDest.absoluteString,
            "size": photoSize,
            "fileName": photoResource.originalFilename,
          ],
          "video": [
            "uri": videoDest.absoluteString,
            "size": videoSize,
            "fileName": videoResource.originalFilename,
          ],
        ])
      }
    }
  }

  // Saves a photo + paired video as a real Live Photo in the camera roll.
  // Both files must carry the original Apple asset-identifier metadata (preserved by exportLivePhotoComponents).
  @objc func saveLivePhoto(
    _ photoPath: String,
    videoPath: String,
    resolver: @escaping RCTPromiseResolveBlock,
    rejecter: @escaping RCTPromiseRejectBlock
  ) {
    let photoURL = URL(fileURLWithPath: photoPath)
    let videoURL = URL(fileURLWithPath: videoPath)

    PHPhotoLibrary.shared().performChanges({
      let request = PHAssetCreationRequest.forAsset()
      request.addResource(with: .photo, fileURL: photoURL, options: nil)
      request.addResource(with: .pairedVideo, fileURL: videoURL, options: nil)
    }) { success, error in
      if success {
        resolver(nil)
      } else {
        let msg = error?.localizedDescription ?? "Unknown error saving Live Photo"
        rejecter("SAVE_FAILED", msg, error as NSError?)
      }
    }
  }
}

@objc(PhotoPicker)
class PhotoPickerModule: NSObject {

  @objc static func requiresMainQueueSetup() -> Bool { true }

  private var activeDelegate: PhotoPickerDelegate?

  @objc func pickAssets(
    _ options: NSDictionary,
    resolver: @escaping RCTPromiseResolveBlock,
    rejecter: @escaping RCTPromiseRejectBlock
  ) {
    let selectionLimit = (options["selectionLimit"] as? Int) ?? 0

    DispatchQueue.main.async {
      guard let presenter = PhotoPickerModule.topMostViewController() else {
        rejecter("NO_PRESENTER", "No view controller available to present the photo picker", nil)
        return
      }

      var configuration = PHPickerConfiguration(photoLibrary: .shared())
      configuration.selectionLimit = selectionLimit
      configuration.filter = .any(of: [.images, .videos])

      let picker = PHPickerViewController(configuration: configuration)
      let delegate = PhotoPickerDelegate(resolver: resolver) { [weak self] in
        self?.activeDelegate = nil
      }
      picker.delegate = delegate
      self.activeDelegate = delegate

      presenter.present(picker, animated: true)
    }
  }

  private static func topMostViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let activeScene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first

    guard let rootViewController = activeScene?.windows.first(where: { $0.isKeyWindow })?.rootViewController
      ?? activeScene?.windows.first?.rootViewController else {
      return nil
    }

    var topViewController = rootViewController
    while let presented = topViewController.presentedViewController {
      topViewController = presented
    }
    return topViewController
  }
}

private final class PhotoPickerDelegate: NSObject, PHPickerViewControllerDelegate {
  private var resolver: RCTPromiseResolveBlock?
  private let onFinish: () -> Void

  init(resolver: @escaping RCTPromiseResolveBlock, onFinish: @escaping () -> Void) {
    self.resolver = resolver
    self.onFinish = onFinish
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)

    guard let resolve = resolver else { return }
    resolver = nil

    let identifiers = results.compactMap { $0.assetIdentifier }.map { ["localIdentifier": $0] }
    resolve(identifiers)
    onFinish()
  }
}
