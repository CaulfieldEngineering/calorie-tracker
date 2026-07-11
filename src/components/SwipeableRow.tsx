import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Trash2, UtensilsCrossed } from 'lucide-react'

export type SwipeOpenSide = 'left' | 'right' | null

interface ActionDef {
  label: string
  Icon: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>
  /** bg + text tailwind classes for the action button. */
  className: string
  onTap: () => void
}

interface Props {
  children: ReactNode
  /** Controlled — null = closed; 'left' / 'right' = revealed on that side. */
  isOpen: SwipeOpenSide
  /** Called when the row should open / close (after a swipe-release or
   *  an outside-tap). Parent uses this to enforce "single open row at a
   *  time" by tracking which row id is open. */
  onOpenChange: (side: SwipeOpenSide) => void
  /** Action revealed by swipe-RIGHT (button on the LEFT). Default = Log. */
  leftAction?: Partial<ActionDef>
  /** Action revealed by swipe-LEFT (button on the RIGHT). Default = Delete. */
  rightAction?: Partial<ActionDef>
  /** Suppress the left (swipe-right) action entirely — no button, no
   *  right-drag. For rows that only have a right-side action (e.g. workouts:
   *  swipe-left to Ignore, nothing on the other side). */
  hideLeftAction?: boolean
}

const ACTION_WIDTH = 96 // px of the revealed button area
const STICK_THRESHOLD = ACTION_WIDTH / 2 // ~48px past closed → snap open

/**
 * iOS Mail / Messages-style swipe-action wrapper (devnote #60 refinement).
 *
 *   • Swipe LEFT → row sticks open with a red Delete on the right.
 *   • Swipe RIGHT → row sticks open with a green Log on the left.
 *   • Past STICK_THRESHOLD on release → snap open. Below → snap closed.
 *   • Hard swipe does NOT auto-commit — user must explicitly tap the
 *     revealed action button to confirm. Avoids accidental commits
 *     (Joe's main complaint about the previous swipe-to-commit pattern).
 *   • Single open row at a time — controlled by the parent. Parent
 *     tracks (id, side); when a different row swipes open, the prior
 *     row's `isOpen` flips back to null and an effect snaps it closed.
 *   • Tap on the row body when open → closes the row (don't fire the
 *     row's primary onClick like opening a detail modal). Tap on the
 *     action button → fires that action.
 *   • Tap anywhere outside the row → closes (mousedown + touchstart).
 *   • Vertical-scroll guard: first 8px of motion locks axis. Vertical
 *     dominance abandons the swipe gesture for that touch.
 */
export function SwipeableRow({
  children,
  isOpen,
  onOpenChange,
  leftAction,
  rightAction,
  hideLeftAction = false,
}: Props) {
  const left: ActionDef = {
    label: leftAction?.label ?? 'Log',
    Icon: leftAction?.Icon ?? UtensilsCrossed,
    className: leftAction?.className ?? 'bg-emerald-700 hover:bg-emerald-600 text-emerald-50',
    onTap: leftAction?.onTap ?? (() => {}),
  }
  const right: ActionDef = {
    label: rightAction?.label ?? 'Delete',
    Icon: rightAction?.Icon ?? Trash2,
    className: rightAction?.className ?? 'bg-rose-700 hover:bg-rose-600 text-rose-50',
    onTap: rightAction?.onTap ?? (() => {}),
  }

  const [dx, setDx] = useState(0)
  const [isDragging, setIsDragging] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const startX = useRef<number | null>(null)
  const startY = useRef<number | null>(null)
  const startDx = useRef(0)
  const horizontalLocked = useRef(false)
  const swipeJustEnded = useRef(false)

  // Sync local dx to controlled isOpen state — used both when the
  // parent opens this row programmatically AND when another row's
  // open snaps this one closed. Synchronous setDx is intentional:
  // the effect runs ONLY on isOpen / isDragging change, not in a loop,
  // and the transition fires from the resulting style update. The lint
  // rule exists to catch render-loop patterns; this isn't one.
  useEffect(() => {
    if (isDragging) return
    /* eslint-disable react-hooks/set-state-in-effect */
    if (isOpen === 'left') setDx(ACTION_WIDTH)
    else if (isOpen === 'right') setDx(-ACTION_WIDTH)
    else setDx(0)
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [isOpen, isDragging])

  // Tap outside closes the row.
  useEffect(() => {
    if (isOpen === null) return
    const onOutside = (e: Event) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        onOpenChange(null)
      }
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('touchstart', onOutside)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('touchstart', onOutside)
    }
  }, [isOpen, onOpenChange])

  function onTouchStart(e: React.TouchEvent) {
    startX.current = e.touches[0].clientX
    startY.current = e.touches[0].clientY
    startDx.current = dx
    horizontalLocked.current = false
    setIsDragging(true)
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
          // Vertical-dominant motion → abandon the swipe so the page
          // can scroll naturally. Reset the start refs so we don't
          // re-engage mid-touch.
          startX.current = null
          startY.current = null
          setIsDragging(false)
          return
        }
      }
    }
    if (horizontalLocked.current) {
      const newDx = startDx.current + ddx
      // Soft cap with a small overshoot allowance so the user gets
      // tactile "you're past the open width" feedback before snap.
      // hideLeftAction clamps right-drag to 0 (no left action to reveal).
      const maxRight = hideLeftAction ? 0 : ACTION_WIDTH * 1.3
      const capped = Math.max(-ACTION_WIDTH * 1.3, Math.min(maxRight, newDx))
      setDx(capped)
    }
  }

  function onTouchEnd() {
    if (horizontalLocked.current) {
      let nextSide: SwipeOpenSide
      if (!hideLeftAction && dx > STICK_THRESHOLD) nextSide = 'left'
      else if (dx < -STICK_THRESHOLD) nextSide = 'right'
      else nextSide = null
      onOpenChange(nextSide)
      // Suppress the synthesized click that some browsers fire after a
      // touch sequence so the row's primary onClick (e.g. open detail
      // modal) doesn't fire on the way out of a swipe.
      swipeJustEnded.current = true
      setTimeout(() => {
        swipeJustEnded.current = false
      }, 100)
    }
    startX.current = null
    startY.current = null
    horizontalLocked.current = false
    setIsDragging(false)
  }

  function onClickCapture(e: React.MouseEvent) {
    if (swipeJustEnded.current) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (isOpen !== null) {
      // Body click while open → close (don't fire row onClick).
      // Action-button clicks carry data-swipe-action; let those through.
      const target = e.target as HTMLElement
      const onAction = target.closest('[data-swipe-action]')
      if (!onAction) {
        e.preventDefault()
        e.stopPropagation()
        onOpenChange(null)
      }
    }
  }

  return (
    <div
      ref={wrapperRef}
      className="relative overflow-hidden"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onClickCapture={onClickCapture}
    >
      {/*
        Right-side action — revealed by swipe LEFT (dx negative). The
        button itself is full-height + ACTION_WIDTH wide, anchored
        right. The row content above slides over it at rest.
      */}
      <button
        type="button"
        data-swipe-action="right"
        aria-label={right.label}
        onClick={(e) => {
          e.stopPropagation()
          right.onTap()
        }}
        className={`absolute inset-y-0 right-0 flex items-center justify-center gap-1.5 text-sm font-medium transition-colors ${right.className}`}
        style={{ width: ACTION_WIDTH }}
        // Only tab-reachable when actually open, otherwise focus jumps
        // are confusing (the button is visually hidden behind the row).
        tabIndex={isOpen === 'right' ? 0 : -1}
      >
        <right.Icon size={16} strokeWidth={2} />
        <span>{right.label}</span>
      </button>
      {/* Left-side action — revealed by swipe RIGHT (dx positive). Suppressed
          when hideLeftAction (rows with only a right-side action). */}
      {!hideLeftAction && (
        <button
          type="button"
          data-swipe-action="left"
          aria-label={left.label}
          onClick={(e) => {
            e.stopPropagation()
            left.onTap()
          }}
          className={`absolute inset-y-0 left-0 flex items-center justify-center gap-1.5 text-sm font-medium transition-colors ${left.className}`}
          style={{ width: ACTION_WIDTH }}
          tabIndex={isOpen === 'left' ? 0 : -1}
        >
          <left.Icon size={16} strokeWidth={2} />
          <span>{left.label}</span>
        </button>
      )}
      {/* Row content. bg-slate-950 covers the buttons at rest. No
          transition during a finger drag (that would lag); transition
          kicks in for snap-open / snap-closed. */}
      <div
        className="relative bg-slate-950"
        style={{
          transform: `translateX(${dx}px)`,
          transition: isDragging ? 'none' : 'transform 200ms ease-out',
        }}
      >
        {children}
      </div>
    </div>
  )
}
