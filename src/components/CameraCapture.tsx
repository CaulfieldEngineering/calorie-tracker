import { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, X } from 'lucide-react'
import { savePhotosToAlbum } from '../lib/photo-library'

interface Shot {
  id: string
  blob: Blob
  url: string // objectURL for the thumbnail
}

interface Props {
  /** How many photos may still be taken (send limit minus already-staged). */
  maxShots: number
  /** Called with the captured photos when the user taps Use. */
  onUse: (files: File[]) => void
  onClose: () => void
}

/** Zoom range reported by the camera track, when iOS exposes it. */
interface ZoomCaps {
  min: number
  max: number
}

type ZoomableCapabilities = MediaTrackCapabilities & {
  zoom?: { min: number; max: number; step?: number }
}

/**
 * Custom multi-shot camera (devnote #145).
 *
 * Full-screen live viewfinder via getUserMedia. Each shutter tap adds a
 * frame to the batch (thumbnail strip, per-shot delete) without leaving
 * the camera; "Use N" hands the batch to the composer.
 *
 * getUserMedia bypasses Apple's camera pipeline (no tap-to-focus, no
 * auto-macro), so two mitigations ship here:
 *  - Real zoom via the track's `zoom` constraint when iOS exposes it
 *    (chips + pinch). Hidden entirely when unsupported.
 *  - A system-camera button that bounces one shot through the native
 *    camera (full focus/macro) and drops it into the same batch.
 *
 * Captured photos are saved to the "Calorie Tracker" Photos album on
 * Use (Settings toggle, native shell only) — deleted shots are not.
 *
 * Falls back to the system capture input when getUserMedia is
 * unavailable (older iOS PWA standalone, permission denied).
 */
export function CameraCapture({ maxShots, onUse, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const systemCamRef = useRef<HTMLInputElement>(null)
  const [shots, setShots] = useState<Shot[]>([])
  const [error, setError] = useState<string | null>(null)
  const [flash, setFlash] = useState(false)
  const [zoomCaps, setZoomCaps] = useState<ZoomCaps | null>(null)
  const [zoom, setZoom] = useState(1)
  const pinchRef = useRef<{ startDist: number; startZoom: number } | null>(null)
  const shotsRef = useRef<Shot[]>([])
  shotsRef.current = shots

  const atLimit = shots.length >= maxShots

  // Start the camera on mount; stop tracks + revoke thumbs on unmount.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        })
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
        }
        // Zoom support (iOS 17+ Safari exposes the zoom constraint).
        const track = stream.getVideoTracks()[0]
        const caps = track?.getCapabilities?.() as ZoomableCapabilities | undefined
        if (caps?.zoom && caps.zoom.max > caps.zoom.min) {
          setZoomCaps({ min: Math.max(1, caps.zoom.min), max: caps.zoom.max })
        }
      } catch {
        if (!cancelled) {
          setError('Camera unavailable — using the system camera instead.')
        }
      }
    })()
    return () => {
      cancelled = true
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
      for (const s of shotsRef.current) URL.revokeObjectURL(s.url)
    }
  }, [])

  // Escape closes (discarding the batch), matching the app's modals.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const applyZoom = useCallback(
    (z: number) => {
      if (!zoomCaps) return
      const clamped = Math.min(zoomCaps.max, Math.max(zoomCaps.min, z))
      setZoom(clamped)
      const track = streamRef.current?.getVideoTracks()[0]
      void track
        ?.applyConstraints({
          advanced: [{ zoom: clamped } as MediaTrackConstraintSet],
        } as MediaTrackConstraints)
        .catch(() => {
          // Constraint rejected — leave the slider state as-is; harmless.
        })
    },
    [zoomCaps],
  )

  // Pinch-to-zoom on the viewfinder.
  function onTouchStart(e: React.TouchEvent) {
    if (e.touches.length !== 2 || !zoomCaps) return
    pinchRef.current = {
      startDist: touchDist(e),
      startZoom: zoom,
    }
  }
  function onTouchMove(e: React.TouchEvent) {
    const pinch = pinchRef.current
    if (!pinch || e.touches.length !== 2) return
    const ratio = touchDist(e) / pinch.startDist
    applyZoom(pinch.startZoom * ratio)
  }
  function onTouchEnd() {
    pinchRef.current = null
  }

  function addShotBlob(blob: Blob) {
    const id = Math.random().toString(36).slice(2, 10)
    setShots((cur) =>
      cur.length >= maxShots ? cur : [...cur, { id, blob, url: URL.createObjectURL(blob) }],
    )
  }

  const takeShot = useCallback(() => {
    const video = videoRef.current
    if (!video || atLimit || video.videoWidth === 0) return
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(video, 0, 0)
    setFlash(true)
    setTimeout(() => setFlash(false), 120)
    canvas.toBlob(
      (blob) => {
        if (blob) addShotBlob(blob)
      },
      'image/jpeg',
      0.9,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atLimit, maxShots])

  function removeShot(id: string) {
    setShots((cur) => {
      const gone = cur.find((s) => s.id === id)
      if (gone) URL.revokeObjectURL(gone.url)
      return cur.filter((s) => s.id !== id)
    })
  }

  function useShots() {
    if (shots.length === 0) return
    const files = shots.map(
      (s, i) =>
        new File([s.blob], `camera-${Date.now()}-${i + 1}.jpg`, {
          type: 'image/jpeg',
        }),
    )
    // Album save honors the Settings toggle; only kept shots are saved.
    void savePhotosToAlbum(shots.map((s) => s.blob))
    onUse(files)
    onClose()
  }

  const zoomChips = zoomCaps
    ? [1, 2, 3].filter((z) => z >= zoomCaps.min && z <= zoomCaps.max)
    : []

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      {/* Viewfinder */}
      <div
        className="relative min-h-0 flex-1"
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        {!error ? (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-8 text-center">
            <p className="text-sm text-slate-400">{error}</p>
            <button
              type="button"
              onClick={() => systemCamRef.current?.click()}
              className="rounded-md bg-slate-100 px-4 py-2 text-sm font-medium text-slate-900"
            >
              Open system camera
            </button>
          </div>
        )}

        {/* Shutter flash */}
        {flash && <div className="pointer-events-none absolute inset-0 bg-white/70" />}

        {/* Top bar: close · system camera · counter */}
        <div className="safe-top absolute inset-x-0 top-0 flex items-center justify-between p-4">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close camera"
            className="relative flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-slate-100 before:absolute before:-inset-1 before:content-['']"
          >
            <X size={20} strokeWidth={2} />
          </button>
          <div className="flex items-center gap-2">
            {!error && (
              <button
                type="button"
                onClick={() => systemCamRef.current?.click()}
                disabled={atLimit}
                aria-label="Take one photo with the system camera"
                title="System camera (native focus and macro)"
                className="relative flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-slate-100 before:absolute before:-inset-1 before:content-[''] disabled:opacity-40"
              >
                <Camera size={17} strokeWidth={1.75} />
              </button>
            )}
            <span className="rounded-full bg-black/50 px-3 py-1 font-mono text-xs tabular-nums text-slate-200">
              {shots.length}/{maxShots}
            </span>
          </div>
        </div>

        {/* Zoom chips (only when the track supports real zoom) */}
        {!error && zoomChips.length > 1 && (
          <div className="absolute inset-x-0 bottom-24 flex justify-center gap-1.5">
            {zoomChips.map((z) => (
              <button
                key={z}
                type="button"
                onClick={() => applyZoom(z)}
                aria-label={`Zoom ${z}x`}
                className={`relative rounded-full px-3 py-1 font-mono text-xs tabular-nums before:absolute before:-inset-1.5 before:content-[''] ${
                  Math.abs(zoom - z) < 0.25
                    ? 'bg-white/90 text-black'
                    : 'bg-black/50 text-slate-200'
                }`}
              >
                {Math.abs(zoom - z) < 0.25 && zoom !== z ? zoom.toFixed(1) : z}x
              </button>
            ))}
          </div>
        )}

        {/* Thumbnail strip */}
        {shots.length > 0 && (
          <ul className="absolute inset-x-0 bottom-3 flex justify-center gap-2 px-4">
            {shots.map((s) => (
              <li key={s.id} className="relative">
                <img
                  src={s.url}
                  alt=""
                  className="h-14 w-14 rounded-md border border-white/20 object-cover"
                />
                <button
                  type="button"
                  onClick={() => removeShot(s.id)}
                  aria-label="Delete photo"
                  className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-black text-[11px] text-white ring-1 ring-white/40 before:absolute before:-inset-2 before:content-['']"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* System-camera input. In normal mode shots append to the batch;
          in error (no getUserMedia) mode it's the only capture path and
          still flows through the batch so Use/delete work the same. */}
      <input
        ref={systemCamRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) addShotBlob(f)
          e.target.value = ''
        }}
      />

      {/* Controls */}
      <div className="safe-bottom flex items-center justify-between bg-black px-8 py-5">
        <button
          type="button"
          onClick={onClose}
          className="w-16 text-left text-sm text-slate-400"
        >
          Cancel
        </button>

        <button
          type="button"
          onClick={takeShot}
          disabled={!!error || atLimit}
          aria-label={atLimit ? 'Photo limit reached' : 'Take photo'}
          className="flex h-[68px] w-[68px] items-center justify-center rounded-full border-4 border-white/90 disabled:opacity-30"
        >
          <span className="block h-[52px] w-[52px] rounded-full bg-white/90" />
        </button>

        <button
          type="button"
          onClick={useShots}
          disabled={shots.length === 0}
          className="w-16 text-right text-sm font-semibold text-emerald-400 disabled:text-slate-600"
        >
          {shots.length > 0 ? `Use ${shots.length}` : 'Use'}
        </button>
      </div>

      {/* Hidden helper so screen readers announce limit state changes. */}
      <span className="sr-only" role="status">
        {atLimit ? 'Photo limit reached' : ''}
      </span>
    </div>
  )
}

function touchDist(e: React.TouchEvent): number {
  const [a, b] = [e.touches[0], e.touches[1]]
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}
