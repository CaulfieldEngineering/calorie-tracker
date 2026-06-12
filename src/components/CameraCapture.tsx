import { useCallback, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'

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

/**
 * Custom multi-shot camera (devnote #145).
 *
 * Full-screen live viewfinder via getUserMedia. Each shutter tap adds a
 * frame to the batch (thumbnail strip, per-shot delete) without leaving
 * the camera; "Use N" hands the batch to the composer. Falls back to the
 * system capture input when getUserMedia is unavailable (older iOS PWA
 * standalone, permission denied).
 *
 * The capped shot count mirrors MAX_IMAGES_PER_SEND so the composer
 * never has to drop photos the user already took.
 */
export function CameraCapture({ maxShots, onUse, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const fallbackRef = useRef<HTMLInputElement>(null)
  const [shots, setShots] = useState<Shot[]>([])
  const [error, setError] = useState<string | null>(null)
  const [flash, setFlash] = useState(false)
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
      // Revoke whatever thumbnails exist at teardown.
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
        if (!blob) return
        const id = Math.random().toString(36).slice(2, 10)
        setShots((cur) =>
          cur.length >= maxShots
            ? cur
            : [...cur, { id, blob, url: URL.createObjectURL(blob) }],
        )
      },
      'image/jpeg',
      0.9,
    )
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
    onUse(files)
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      {/* Viewfinder */}
      <div className="relative min-h-0 flex-1">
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
              onClick={() => fallbackRef.current?.click()}
              className="rounded-md bg-slate-100 px-4 py-2 text-sm font-medium text-slate-900"
            >
              Open system camera
            </button>
            <input
              ref={fallbackRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files
                if (f?.length) {
                  onUse(Array.from(f))
                  onClose()
                }
                e.target.value = ''
              }}
            />
          </div>
        )}

        {/* Shutter flash */}
        {flash && <div className="pointer-events-none absolute inset-0 bg-white/70" />}

        {/* Close (top-left) + counter (top-right) */}
        <div className="safe-top absolute inset-x-0 top-0 flex items-center justify-between p-4">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close camera"
            className="relative flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-slate-100 before:absolute before:-inset-1 before:content-['']"
          >
            <X size={20} strokeWidth={2} />
          </button>
          <span className="rounded-full bg-black/50 px-3 py-1 font-mono text-xs tabular-nums text-slate-200">
            {shots.length}/{maxShots}
          </span>
        </div>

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
