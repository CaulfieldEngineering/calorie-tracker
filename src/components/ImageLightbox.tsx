import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'

interface Props {
  src: string
  alt?: string
  onClose: () => void
}

/**
 * Full-viewport image preview overlay.
 *
 * Closes on: X button, tap outside the image, Escape, swipe-down on mobile.
 *
 * Z-index sits above everything (modals, dropdowns), so it works even when
 * stacked over another modal — a thumbnail in EntryDetailModal can open the
 * lightbox without z-fighting.
 *
 * The Escape listener uses capture phase: if a parent modal has its own
 * Escape handler, the lightbox needs to win because it's the top-most
 * dismissable layer.
 */
export function ImageLightbox({ src, alt, onClose }: Props) {
  const touchStartY = useRef<number | null>(null)
  const [translateY, setTranslateY] = useState(0)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    // Lock body scroll while open. Body is already overflow:hidden globally
    // but a parent modal might have its own scroller — this keeps anything
    // from jiggling while the user pans.
    const prevTouch = document.body.style.touchAction
    document.body.style.touchAction = 'none'
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.body.style.touchAction = prevTouch
    }
  }, [onClose])

  function onTouchStart(e: React.TouchEvent) {
    touchStartY.current = e.touches[0].clientY
  }
  function onTouchMove(e: React.TouchEvent) {
    if (touchStartY.current == null) return
    const dy = e.touches[0].clientY - touchStartY.current
    if (dy > 0) setTranslateY(dy)
  }
  function onTouchEnd() {
    if (translateY > 120) {
      onClose()
    } else {
      setTranslateY(0)
    }
    touchStartY.current = null
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt || 'Image preview'}
      onClick={onClose}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90 backdrop-blur-sm"
      style={{
        // Smooth swipe-down feedback. We snap back to 0 on insufficient drag
        // and tween to onClose otherwise — but onClose unmounts immediately,
        // so the transition only really matters for the snap-back path.
        transform: `translateY(${translateY}px)`,
        transition: translateY === 0 ? 'transform 180ms ease-out' : 'none',
      }}
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close preview"
        className="safe-top absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-slate-900/80 text-slate-200 ring-1 ring-slate-700 hover:bg-slate-800"
      >
        <X size={18} strokeWidth={2} />
      </button>
      <img
        src={src}
        alt={alt ?? ''}
        // Stop propagation so tapping the image itself doesn't dismiss.
        onClick={(e) => e.stopPropagation()}
        className="max-h-[92vh] max-w-[92vw] object-contain"
      />
    </div>
  )
}
