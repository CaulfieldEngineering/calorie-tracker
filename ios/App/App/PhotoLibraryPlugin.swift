import Foundation
import Capacitor
import Photos

/// Saves photos taken inside the app into a "Calorie Tracker" album in the
/// user's photo library (created on first save). Uses add-only photo
/// authorization — we never read the library. JS side:
/// src/lib/photo-library.ts; toggled by the Settings "save to Photos" switch.
@objc(PhotoLibraryPlugin)
public class PhotoLibraryPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PhotoLibraryPlugin"
    public let jsName = "PhotoLibrary"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "savePhoto", returnType: CAPPluginReturnPromise)
    ]

    private static let albumName = "Calorie Tracker"

    @objc func savePhoto(_ call: CAPPluginCall) {
        guard
            let dataUrl = call.getString("dataUrl"),
            let commaIdx = dataUrl.range(of: ","),
            let data = Data(base64Encoded: String(dataUrl[commaIdx.upperBound...]))
        else {
            call.reject("dataUrl (base64 data URL) is required")
            return
        }

        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                call.reject("photo library access denied")
                return
            }
            Self.fetchOrCreateAlbum { album in
                guard let album = album else {
                    call.reject("could not create album")
                    return
                }
                PHPhotoLibrary.shared().performChanges({
                    let creation = PHAssetCreationRequest.forAsset()
                    creation.addResource(with: .photo, data: data, options: nil)
                    if let placeholder = creation.placeholderForCreatedAsset,
                       let addTo = PHAssetCollectionChangeRequest(for: album) {
                        addTo.addAssets([placeholder] as NSArray)
                    }
                }) { success, error in
                    if success {
                        call.resolve()
                    } else {
                        call.reject(error?.localizedDescription ?? "save failed")
                    }
                }
            }
        }
    }

    private static func fetchOrCreateAlbum(_ completion: @escaping (PHAssetCollection?) -> Void) {
        let options = PHFetchOptions()
        options.predicate = NSPredicate(format: "title = %@", albumName)
        let existing = PHAssetCollection.fetchAssetCollections(
            with: .album, subtype: .albumRegular, options: options)
        if let album = existing.firstObject {
            completion(album)
            return
        }
        var placeholderId: String?
        PHPhotoLibrary.shared().performChanges({
            let create = PHAssetCollectionChangeRequest
                .creationRequestForAssetCollection(withTitle: albumName)
            placeholderId = create.placeholderForCreatedAssetCollection.localIdentifier
        }) { success, _ in
            guard success, let id = placeholderId else {
                completion(nil)
                return
            }
            let fetched = PHAssetCollection.fetchAssetCollections(
                withLocalIdentifiers: [id], options: nil)
            completion(fetched.firstObject)
        }
    }
}
