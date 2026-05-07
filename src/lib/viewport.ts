/**
 * Pin the layout to the actual visible viewport.
 *
 * iOS PWA standalone mode plays games with `100dvh` — depending on iOS
 * version it can return the full physical screen height (including the
 * home-indicator zone) or the visible-viewport height (above the
 * indicator), and the two don't match. Either choice can leave an empty
 * solid-colour band below the bottom nav (devnote bug #18).
 *
 * `window.innerHeight` is consistently the visible-viewport height in
 * PWA standalone, so we use that as the source of truth and expose it as
 * `--app-h` for the CSS in src/index.css to consume. Updates on
 * resize / orientationchange / visualViewport.resize so the layout
 * follows keyboard transitions cleanly.
 */
export function installViewportSync(): () => void {
  const root = document.documentElement
  const set = () => {
    const h = window.innerHeight
    if (h > 0) root.style.setProperty('--app-h', `${h}px`)
  }
  set()
  window.addEventListener('resize', set)
  window.addEventListener('orientationchange', set)
  const vv = window.visualViewport
  vv?.addEventListener('resize', set)
  return () => {
    window.removeEventListener('resize', set)
    window.removeEventListener('orientationchange', set)
    vv?.removeEventListener('resize', set)
    root.style.removeProperty('--app-h')
  }
}
