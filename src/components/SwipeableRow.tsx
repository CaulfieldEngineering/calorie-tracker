import { useRef, useState, type ReactNode } from 'react'
import { Trash2, UtensilsCrossed } from 'lucide-react'

interface Props {
  children: ReactNode
  /** Fires when user swipes LEFT past the commit threshold. */
  onSwipeLeft?: () => void
  /** Fires when user swipes RIGHT past the commit threshold. */
  onSwipeRight?: () => void
  /** Optional override for the right-action label. Default "Delete". */
  leftActionLabel?: string
  /** Optional override for the left-action label. Default "Log". */
  rightActionLabel?: string
}

/**
 * iOS-style swipe-action wrapper for list rows (devnote #60).
 *
 *   • Swipe LEFT  → reveals red Delete action on the right.
 *   • Swipe RIGHT → reveals green Log action on the left.
 *   • Past commit threshold (~110px) on release → fires the
 *     corresponding onSwipe* callback. Snap back to 0 either way.
 *
 * Direction-locking on first significant motion keeps vertical scroll
 * working — if the user's first 8px of motion is more vertical than
 * horizontal, this row abandons the swipe gesture for that touch.
 *
 * No new dependencies — manual touch-event implementation. Doesn't
 * preventDefault on touchmove (would require a non-passive listener
 * via useEffect / addEventListener); the small page-scroll bleed
 * during a clearly-horizontal swipe is acceptable and the snap-back
 * resets state cleanly.
 */
export function SwipeableRow({
  children,
  onSwipeLeft,
  onSwipeRight,
  leftActionLabel = 'Log',
  rightActionLabel = 'Delete',
}: Props) {
  const [dx, setDx] = useState(0)
  const startX = useRef<number | null>(null)
  const startY = useRef<number | null>(null)
  const horizontalLocked = useRef(false)
  const swipeFired = useRef(false)

  const COMMIT = 110
  const REVEAL = 60

  function onTouchStart(e: React.TouchEvent) {
    startX.current = e.touches[0].clientX
    startY.current = e.touches[0].clientY
    horizontalLocked.current = false
    swipeFired.current = false
  }

  function onTouchMove(e: React.TouchEvent) {
    if (startX.current == null || startY.current == null) return
    const ddx = e.touches[0].clientX - startX.current
    const ddy = e.touches[0].clientY - startY.current
    if (!horizontalLocked.current) {
      if (Math.abs(ddx) > 8 || Math.abs(ddy) > 8) {
        if (Math.abs(ddx) > Math.abs(ddy)) {
          horizontalLocked.current = true
        } else {
          startX.current = null
          startY.current = null
          return
        }
      }
    }
    if (horizontalLocked.current) {
      // Cap displacement so the row doesn't fly off screen — gives
      // a natural rubberband feel past the commit point.
      const capped = Math.max(-220, Math.min(220, ddx))
      setDx(capped)
    }
  }

  function onTouchEnd() {
    if (Math.abs(dx) >= COMMIT) {
      if (dx > 0 && onSwipeRight) {
        onSwipeRight()
        swipeFired.current = true
      } else if (dx < 0 && onSwipeLeft) {
        onSwipeLeft()
        swipeFired.current = true
      }
    }
    setDx(0)
    startX.current = null
    startY.current = null
    horizontalLocked.current = false
  }

  // Suppress the click that browsers synthesize after a touch sequence
  // when our swipe actually committed — otherwise the row's onOpen
  // would fire right after onSwipe*.
  function onClickCapture(e: React.MouseEvent) {
    if (swipeFired.current) {
      e.preventDefault()
      e.stopPropagation()
      swipeFired.current = false
    }
  }

  // Visual hint: brighten the action bg once we're past the reveal
  // threshold so the user knows their motion is "registering".
  const leftActive = dx >= REVEAL
  const rightActive = dx <= -REVEAL

  return (
    <div
      className="relative overflow-hidden"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onClickCapture={onClickCapture}
    >
      {/*
        Right-side action (revealed by swipe LEFT, dx < 0). Sits behind
        the row content; the row's bg covers it at rest.
      */}
      <div
        className={`pointer-events-none absolute inset-y-0 right-0 flex items-center justify-end gap-1.5 px-5 text-sm font-medium text-rose-50 transition-colors ${
          rightActive ? 'bg-rose-600' : 'bg-rose-700'
        }`}
        aria-hidden="true"
      >
        <Trash2 size={16} strokeWidth={2} />
        <span>{rightActionLabel}</span>
      </div>
      {/* Left-side action (revealed by swipe RIGHT, dx > 0). */}
      <div
        className={`pointer-events-none absolute inset-y-0 left-0 flex items-center justify-start gap-1.5 px-5 text-sm font-medium text-emerald-50 transition-colors ${
          leftActive ? 'bg-emerald-600' : 'bg-emerald-700'
        }`}
        aria-hidden="true"
      >
        <UtensilsCrossed size={16} strokeWidth={2} />
        <span>{leftActionLabel}</span>
      </div>
      {/*
        Row content. bg-slate-950 (matches the page bg) so the action
        layers behind are fully covered at rest. Translates with the
        finger; transition only kicks in during the snap-back to dx=0
        so dragging stays pinned to the touch.
      */}
      <div
        className="relative bg-slate-950"
        style={{
          transform: `translateX(${dx}px)`,
          transition: dx === 0 ? 'transform 200ms ease-out' : 'none',
        }}
      >
        {children}
      </div>
    </div>
  )
}
