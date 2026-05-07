import { useEffect, useState } from 'react'

/**
 * Temporary diagnostic overlay (devnote #18) for the iOS-PWA bottom-nav
 * gap that has resisted seven previous fixes. Renders a small
 * fixed-bottom-right pill with live measurements:
 *
 *  - window.innerHeight                    (visible viewport)
 *  - document.documentElement.clientHeight (layout-viewport-y)
 *  - screen.height                         (physical screen)
 *  - body.getComputedStyle().height        (what our CSS evaluated 100lvh to)
 *  - <nav>.getBoundingClientRect().bottom  (where the nav actually ends)
 *  - delta = innerHeight - nav.bottom       (size of the visible gap)
 *  - env(safe-area-inset-bottom) probed via a hidden div
 *  - visualViewport.height                 (iOS visual-viewport hook)
 *
 * Joe screenshots this and shares — the numbers tell us exactly which
 * coordinate system iOS is putting the nav into.
 *
 * Activation: only when the URL has `?debug=nav` OR when
 * `localStorage.debug_nav === '1'`. So it's a no-op for normal users
 * and we don't have to ship a separate "yank-the-debug" follow-up.
 */
export function NavGapDebug() {
  const [enabled] = useState(() => {
    if (typeof window === 'undefined') return false
    if (window.location.search.includes('debug=nav')) return true
    try {
      return localStorage.getItem('debug_nav') === '1'
    } catch {
      return false
    }
  })
  const [stats, setStats] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!enabled) return
    const measure = () => {
      const nav = document.querySelector<HTMLElement>('nav.md\\:hidden')
      const navRect = nav?.getBoundingClientRect()
      const navBottom = navRect ? Math.round(navRect.bottom) : NaN
      const innerH = window.innerHeight
      // Probe env(safe-area-inset-bottom) by reading a known styled element.
      const probe = document.createElement('div')
      probe.style.cssText = 'position:absolute;visibility:hidden;padding-bottom:env(safe-area-inset-bottom);'
      document.body.appendChild(probe)
      const sab = parseFloat(getComputedStyle(probe).paddingBottom) || 0
      probe.remove()
      const bodyH = parseFloat(getComputedStyle(document.body).height) || 0
      const docH = document.documentElement.clientHeight
      const visualH = window.visualViewport?.height ?? NaN
      const navW = nav ? Math.round(nav.getBoundingClientRect().width) : NaN
      setStats({
        innerH: String(innerH),
        docH: String(docH),
        screen: `${screen.width}x${screen.height}`,
        bodyH: String(Math.round(bodyH)),
        navBottom: String(navBottom),
        gap: String(Math.round(innerH - navBottom)),
        sab: String(Math.round(sab)),
        visualH: Number.isFinite(visualH) ? String(Math.round(visualH)) : 'na',
        navW: String(navW),
        ua: navigator.userAgent.includes('Mobile') ? 'mob' : 'desk',
        standalone: window.matchMedia('(display-mode: standalone)').matches ? 'pwa' : 'br',
      })
    }
    measure()
    const id = window.setInterval(measure, 500)
    window.addEventListener('resize', measure)
    window.visualViewport?.addEventListener('resize', measure)
    return () => {
      window.clearInterval(id)
      window.removeEventListener('resize', measure)
      window.visualViewport?.removeEventListener('resize', measure)
    }
  }, [enabled])

  if (!enabled) return null
  return (
    <div
      style={{
        position: 'fixed',
        right: 4,
        bottom: 4,
        zIndex: 9999,
        padding: '4px 6px',
        background: 'rgba(220, 38, 38, 0.92)',
        color: '#fff',
        font: '10px ui-monospace, monospace',
        borderRadius: 4,
        lineHeight: 1.25,
        maxWidth: '60vw',
        pointerEvents: 'none',
        whiteSpace: 'pre',
      }}
      aria-hidden="true"
    >
      {`inner: ${stats.innerH}  doc: ${stats.docH}
screen: ${stats.screen}  body: ${stats.bodyH}
nav bot: ${stats.navBottom}  gap: ${stats.gap}
sab: ${stats.sab}  visual: ${stats.visualH}
${stats.ua} ${stats.standalone}`}
    </div>
  )
}
