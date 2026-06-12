import { Capacitor, registerPlugin } from '@capacitor/core'
import { loadSettings } from './settings'

/**
 * Save photos taken in the app to the "Calorie Tracker" album in the
 * iOS photo library. Native shell only (PHPhotoLibrary, add-only auth);
 * everything no-ops on web/PWA. Controlled by the Settings toggle
 * `savePhotosToAlbum` (default on).
 *
 * Native side: ios/App/App/PhotoLibraryPlugin.swift.
 */
interface PhotoLibraryPlugin {
  savePhoto(options: { dataUrl: string }): Promise<void>
}

const PhotoLibrary = registerPlugin<PhotoLibraryPlugin>('PhotoLibrary')

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

/**
 * Best-effort save of captured photos to the album. Honors the settings
 * toggle; never throws (a denied permission or old shell build must not
 * break the capture flow).
 */
export async function savePhotosToAlbum(blobs: Blob[]): Promise<void> {
  try {
    if (!Capacitor.isNativePlatform()) return
    if (!loadSettings().savePhotosToAlbum) return
    for (const blob of blobs) {
      const dataUrl = await blobToDataUrl(blob)
      await PhotoLibrary.savePhoto({ dataUrl })
    }
  } catch (err) {
    console.warn('[photo-library] save failed:', err)
  }
}
