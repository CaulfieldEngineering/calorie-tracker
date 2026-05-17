import { useEffect, type RefObject } from 'react'

/**
 * Trap keyboard focus inside `ref` while `active` is true, and
 * restore focus to the trigger element when the trap deactivates
 * (devnote #83 batch 3).
 *
 * Applied to every overlay/modal in the app — EntryDetailModal,
 * MealDetailModal, MealFormModal, DevNoteModal, DevNotesModal,
 * ImageLightbox. Without this, Tab from inside a modal escapes
 * to the page underneath (the chat scroll area, the Diary day
 * rows, etc.), which is the canonical a11y modal failure mode.
 *
 * Behavior:
 *  - On `active` going true: snapshot document.activeElement so
 *    we know where to return focus on close.
 *  - On Tab inside the trapped container: cycle through focusable
 *    descendants, wrapping from last → first (or first → last on
 *    Shift+Tab).
 *  - On `active` going false: restore focus to the snapshotted
 *    element, if it's still in the DOM and focusable.
 *
 * Intentionally a tiny in-house hook — pulling focus-trap-react
 * would add ~8 KB for one keydown handler.
 */
export function useFocusTrap(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  /**
   * Optional element to focus first when the trap activates.
   * Typical use: the title <input> of a form modal so opening
   * goes straight to "ready to type" instead of "Close X focused".
   * When null/undefined, falls back to the container's first
   * focusable child.
   */
  initialFocus?: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!active) return
    const container = ref.current
    if (!container) return

    const previouslyFocused = document.activeElement as HTMLElement | null

    // Initial focus: prefer the caller-supplied target, otherwise
    // the first focusable child. Defer one frame so any open-
    // animation transform doesn't race the focus call.
    const target = initialFocus?.current ?? getFocusable(container)[0]
    if (target) {
      requestAnimationFrame(() => target.focus())
    }

    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Tab') return
      if (!container) return
      const items = getFocusable(container)
      if (items.length === 0) {
        // Nothing focusable — swallow Tab so it doesn't escape.
        e.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const activeEl = document.activeElement as HTMLElement | null
      if (e.shiftKey) {
        if (activeEl === first || !container.contains(activeEl)) {
          e.preventDefault()
          last.focus()
        }
      } else {
        if (activeEl === last || !container.contains(activeEl)) {
          e.preventDefault()
          first.focus()
        }
      }
    }

    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      // Restore focus to the trigger if it's still around. Guard
      // against the trigger being unmounted (e.g. nested modals)
      // by checking focus()-ability before invoking.
      if (
        previouslyFocused &&
        typeof previouslyFocused.focus === 'function' &&
        document.body.contains(previouslyFocused)
      ) {
        previouslyFocused.focus()
      }
    }
    // initialFocus is intentionally not a dependency — it's read
    // once at activation time. Re-running the trap when the caller
    // gets a fresh ref every render would re-fire the focus and
    // overwrite the user's tab navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, active])
}

/**
 * Standard focusable-selector list. Includes form controls, links
 * with hrefs, native buttons, anything tabindex >= 0, and audio/
 * video controls. Excludes anything with tabindex="-1" or disabled.
 */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  'audio[controls]',
  'video[controls]',
  'details > summary',
].join(',')

function getFocusable(container: HTMLElement): HTMLElement[] {
  const all = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
  return all.filter((el) => {
    // Skip elements that are visually hidden / display:none. A
    // standard "is offsetParent null" check catches both cases plus
    // detached subtrees. The :not([disabled]) filters in the
    // selector handle the input-disabled case.
    if (el.offsetParent === null && el !== document.activeElement) return false
    return true
  })
}
