import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { DevNotesPanel } from './DevNotesPanel'
import { useFocusTrap } from '../lib/useFocusTrap'

interface Props {
  onClose: () => void
}

/**
 * Centered floating modal hosting the dev-notes panel (devnote #53).
 * Same modal pattern as EntryDetailModal / ImageLightbox: full-viewport
 * dim backdrop, inset wrapper that respects safe-area on top/bottom,
 * panel with rounded corners on all four sides and a max-w cap.
 *
 * Close: X / tap-outside / Escape / swipe-down on mobile.
 */
export function DevNotesModal({ onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null)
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
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])

  // Trap Tab inside the modal (devnote #83 batch 3).
  useFocusTrap(dialogRef, true)

  function onTouchStart(e: React.TouchEvent) {
    touchStartY.current = e.touches[0].clientY
  }
  function onTouchMove(e: React.TouchEvent) {
    if (touchStartY.current == null) return
    const dy = e.touches[0].clientY - touchStartY.current
    if (dy > 0) setTranslateY(dy)
  }
  function onTouchEnd() {
    if (translateY > 120) onClose()
    else setTranslateY(0)
    touchStartY.current = null
  }

  return (
    <div
      role="presentation"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm"
    >
      <div
        className="absolute flex items-center justify-center"
        style={{
          inset:
            'max(env(safe-area-inset-top), 5vh) 5vw max(env(safe-area-inset-bottom), 5vh) 5vw',
        }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="dev-notes-modal-title"
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          style={{
            transform: `translateY(${translateY}px)`,
            transition: translateY === 0 ? 'transform 180ms ease-out' : 'none',
          }}
          className="flex max-h-full w-full max-w-2xl flex-col rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl outline-none"
        >
          <header className="flex items-center justify-between border-b border-slate-800/60 px-5 py-3">
            <h2 id="dev-notes-modal-title" className="text-sm font-semibold tracking-tight text-slate-100">
              Dev Notes
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-800 hover:text-slate-300"
            >
              <X size={14} strokeWidth={2} />
            </button>
          </header>
          <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-5">
            <DevNotesPanel bare />
          </div>
        </div>
      </div>
    </div>
  )
}
