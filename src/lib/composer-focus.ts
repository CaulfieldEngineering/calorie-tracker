/**
 * Composer focus state (devnote #63).
 *
 * The chat composer textarea sets this true on focus / false on blur.
 * MobileNav subscribes and hides itself while focused so the iOS soft
 * keyboard's accessory bar can sit flush against the composer with no
 * empty tab strip in between.
 *
 * Why module-level pub/sub rather than React context: the only consumer
 * outside Chat.tsx is MobileNav, and the state needs to survive React
 * re-renders that happen while the keyboard animates. A simple Set of
 * listeners keeps the boundary tight and avoids re-rendering everything
 * inside a context provider every time focus toggles.
 */

let focused = false
const listeners = new Set<() => void>()

export function setComposerFocused(next: boolean): void {
  if (focused === next) return
  focused = next
  for (const cb of listeners) cb()
}

export function getComposerFocused(): boolean {
  return focused
}

export function subscribeComposerFocus(cb: () => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
