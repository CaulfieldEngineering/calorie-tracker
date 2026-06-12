import { useEffect, useRef } from 'react'
import { Plus } from 'lucide-react'
import { setComposerFocused } from '../lib/composer-focus'
import { OPEN_CAMERA_EVENT } from './NativeBridges'

interface Props {
  onFiles: (files: FileList) => void
  /**
   * When true the button is greyed out and the file picker doesn't
   * open. Used by Chat.tsx to enforce MAX_IMAGES_PER_SEND (#126).
   * The aria-label switches to the limit message so screen readers
   * explain why the button doesn't respond.
   */
  disabled?: boolean
  /** Title-attribute tooltip shown on hover when disabled. */
  disabledHint?: string
}

export function AttachButton({ onFiles, disabled = false, disabledHint }: Props) {
  const ref = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<HTMLInputElement>(null)

  // Widget deep link calorietracker://camera (#144): NativeBridges
  // navigates to Chat and fires this event; we open the CAMERA input —
  // its `capture` attribute makes iOS skip the picker sheet and jump
  // straight into the viewfinder. The + button keeps the full picker
  // (library / camera / files) via the other input.
  useEffect(() => {
    const open = () => {
      if (disabled) return
      setComposerFocused(false)
      cameraRef.current?.click()
    }
    window.addEventListener(OPEN_CAMERA_EVENT, open)
    return () => window.removeEventListener(OPEN_CAMERA_EVENT, open)
  }, [disabled])

  return (
    <>
      <button
        type="button"
        // preventDefault on mousedown so a tap while the chat textarea
        // is focused doesn't blur it + close the keyboard before the
        // click fires (devnote #71 — same issue the Send button had).
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (disabled) return
          // Diagnostic (#95). Joe reported that attaching a photo
          // was occasionally taking him to Settings and leaving the
          // bottom nav locked. Log the click so the next bad-flow
          // trace tells us whether AttachButton fired at all.
          console.log('[attach-click] opening file picker')
          // Force composerFocused=false BEFORE triggering the file
          // picker (#95). The native iOS picker takes focus away
          // from our textarea, but the React onBlur on the textarea
          // can race the picker open and leave the module-level
          // composerFocused flag stuck on `true`. With the flag
          // stuck, MobileNav was returning null on every route
          // (#94 added a route-gate so this only matters on /chat,
          // but we want the chat nav back too once the user
          // returns from the picker). Clearing the flag here is
          // the primary safety net; the visibilitychange + onChange
          // listeners below are belt-and-suspenders.
          setComposerFocused(false)
          ref.current?.click()
        }}
        disabled={disabled}
        aria-label={disabled ? (disabledHint ?? 'Attach photo (limit reached)') : 'Attach photo'}
        title={disabled ? disabledHint : undefined}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-slate-800 disabled:hover:text-slate-400"
      >
        <Plus size={18} strokeWidth={1.75} />
      </button>
      <input
        ref={ref}
        type="file"
        accept="image/*"
        multiple
        onChange={handlePicked}
        className="hidden"
      />
      {/* Camera-direct input for the widget deep link (#144): the
          `capture` attribute sends iOS straight to the viewfinder,
          no picker sheet. Single shot — capture inputs ignore
          `multiple` (multi-shot is devnote #145). */}
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handlePicked}
        className="hidden"
      />
    </>
  )

  function handlePicked(e: React.ChangeEvent<HTMLInputElement>) {
    // Diagnostic (#95).
    console.log(
      '[attach-onchange] files=',
      e.target.files?.length ?? 0,
      'visibilityState=',
      typeof document !== 'undefined' ? document.visibilityState : 'n/a',
    )
    // Belt-and-suspenders: clear composerFocused on the
    // return path too (#95). If the picker open didn't
    // route through our onClick (e.g., focus restored via
    // Tab + Space on desktop, or a programmatic future
    // call site that bypasses the button), this still
    // releases the flag once the user comes back with
    // selected files.
    setComposerFocused(false)
    if (e.target.files?.length) onFiles(e.target.files)
    e.target.value = ''
  }
}
