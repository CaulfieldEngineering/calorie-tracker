import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { useFocusTrap } from '../lib/useFocusTrap'

type Props =
  | {
      src: string
      alt?: string
      images?: undefined
      startIndex?: undefined
      onClose: () => void
    }
  | {
      src?: undefined
      alt?: undefined
      images: string[]
      startIndex?: number
      onClose: () => void
    }

/**
 * Image preview overlay.
 *
 * Inset modal frame (~5vh / 5vw margins) with full-viewport dim backdrop —
 * tweaked from the original full-screen treatment per devnote #37 so the
 * lightbox feels like a floating modal rather than a takeover.
 *
 * Two modes:
 *  - Single image: pass `src` (and optional `alt`).
 *  - Paginated:    pass `images` array (+ optional `startIndex`); arrows
 *    render at the sides, swipe-left/right navigates, and the index is
 *    shown as "n / N" in the top-left.
 *
 * Dismiss affordances (all three modes):
 *  - tap outside the image
 *  - X button (top right)
 *  - Escape key
 *  - swipe-down on mobile (vertical dominant gesture)
 *
 * The Escape listener uses capture phase so a parent modal that also
 * listens to Escape doesn't eat the event — the lightbox is always the
 * topmost dismissable layer.
 */
export function ImageLightbox(props: Props) {
  const onClose = props.onClose
  // Normalise both API shapes into a single (images, index) pair so the
  // render path doesn't have to branch.
  const images = 'images' in props && props.images ? props.images : [props.src!]
  const initialIndex = Math.min(
    Math.max(0, ('startIndex' in props && props.startIndex) || 0),
    images.length - 1,
  )
  const [index, setIndex] = useState(initialIndex)
  const touchStart = useRef<{ x: number; y: number } | null>(null)
  const [translateY, setTranslateY] = useState(0)
  const dialogRef = useRef<HTMLDivElement>(null)
  // Trap Tab inside the lightbox (devnote #83 batch 3).
  useFocusTrap(dialogRef, true)
  const total = images.length
  const showNav = total > 1

  function go(delta: number) {
    setIndex((i) => {
      const next = i + delta
      if (next < 0 || next >= total) return i
      return next
    })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
        return
      }
      if (e.key === 'ArrowRight' && showNav) {
        e.stopPropagation()
        go(1)
        return
      }
      if (e.key === 'ArrowLeft' && showNav) {
        e.stopPropagation()
        go(-1)
      }
    }
    document.addEventListener('keydown', onKey, true)
    // Lock body touch-action so swipe gestures don't bleed through into a
    // parent modal's scroller while the lightbox is open.
    const prevTouch = document.body.style.touchAction
    document.body.style.touchAction = 'none'
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.body.style.touchAction = prevTouch
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, showNav])

  function onTouchStart(e: React.TouchEvent) {
    touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
  }
  function onTouchMove(e: React.TouchEvent) {
    if (!touchStart.current) return
    const dy = e.touches[0].clientY - touchStart.current.y
    const dx = e.touches[0].clientX - touchStart.current.x
    // Vertical dominant: track the drag for swipe-down dismiss.
    if (dy > 0 && Math.abs(dy) > Math.abs(dx)) setTranslateY(dy)
  }
  function onTouchEnd(e: React.TouchEvent) {
    if (!touchStart.current) return
    const finalTouch = e.changedTouches[0]
    const dy = finalTouch.clientY - touchStart.current.y
    const dx = finalTouch.clientX - touchStart.current.x
    const SWIPE_THRESHOLD = 60
    // Horizontal dominant + significant: paginate.
    if (showNav && Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > SWIPE_THRESHOLD) {
      go(dx < 0 ? 1 : -1)
    } else if (translateY > 120) {
      onClose()
    }
    setTranslateY(0)
    touchStart.current = null
  }

  const current = images[index]

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={('alt' in props && props.alt) || 'Image preview'}
      onClick={onClose}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      className="fixed inset-0 z-[100] bg-black/85 backdrop-blur-sm"
      style={{
        transform: `translateY(${translateY}px)`,
        transition: translateY === 0 ? 'transform 180ms ease-out' : 'none',
      }}
    >
      {/*
        Inset modal frame. Backdrop above is full-viewport; the visible
        "modal" is this 90vw / 90vh box centered inside. The image scales
        within the frame (object-contain) and the controls anchor to the
        frame, not the screen edges, so the close button can't overlap the
        notch / safe area.
      */}
      <div
        className="absolute flex items-center justify-center"
        style={{ inset: 'max(env(safe-area-inset-top), 5vh) 5vw max(env(safe-area-inset-bottom), 5vh) 5vw' }}
      >
        {showNav && (
          <span
            aria-live="polite"
            className="pointer-events-none absolute left-2 top-2 rounded-full bg-slate-900/80 px-2 py-0.5 text-[11px] font-medium text-slate-200 ring-1 ring-slate-700"
          >
            {index + 1} / {total}
          </span>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onClose()
          }}
          aria-label="Close preview"
          // Pure flex centering, no padding — the previous safe-top class
          // pushed the icon down inside this fixed-size circle (devnote #38).
          className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-full bg-slate-900/80 text-slate-200 ring-1 ring-slate-700 hover:bg-slate-800"
        >
          <X size={18} strokeWidth={2} />
        </button>

        {showNav && index > 0 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              go(-1)
            }}
            aria-label="Previous image"
            className="absolute left-2 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full bg-slate-900/80 text-slate-200 ring-1 ring-slate-700 hover:bg-slate-800"
          >
            <ChevronLeft size={20} strokeWidth={2} />
          </button>
        )}
        {showNav && index < total - 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              go(1)
            }}
            aria-label="Next image"
            className="absolute right-2 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full bg-slate-900/80 text-slate-200 ring-1 ring-slate-700 hover:bg-slate-800"
          >
            <ChevronRight size={20} strokeWidth={2} />
          </button>
        )}

        <img
          key={current /* re-mount on nav so the next image gets a fresh decode pass */}
          src={current}
          alt=""
          onClick={(e) => e.stopPropagation()}
          className="max-h-full max-w-full rounded-md object-contain shadow-2xl"
        />
      </div>
    </div>
  )
}
