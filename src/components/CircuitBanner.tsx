import { useEffect, useState } from 'react'
import {
  type CircuitState,
  getCircuitState,
  manualClose,
  subscribe,
} from '../lib/circuit-breaker'

/**
 * Sticky banner shown while the throttle circuit is open
 * (devnote #101). Lives at the top of the App shell so it's
 * visible regardless of which tab the user is on.
 *
 * Renders nothing when the circuit is closed (the common case).
 * When open, shows a countdown to the next auto-probe and a
 * "Retry now" button that forces the breaker closed so the next
 * request actually attempts the server.
 */
export function CircuitBanner() {
  const [state, setState] = useState<CircuitState>(getCircuitState)
  // Stored "now" — refreshed by the tick effect below so the
  // countdown can re-render every second without calling Date.now()
  // during the render itself (react-hooks/purity).
  const [now, setNow] = useState<number>(() => Date.now())

  useEffect(() => {
    const unsub = subscribe(() => setState(getCircuitState()))
    return unsub
  }, [])

  // Tick once a second while the banner is visible so the
  // countdown stays current. Doesn't run when the circuit is
  // closed (no banner).
  useEffect(() => {
    if (!state.open) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [state.open])

  if (!state.open) return null

  const remainingMs = Math.max(0, state.openUntil - now)
  const remainingSec = Math.ceil(remainingMs / 1000)
  const label =
    remainingSec > 60
      ? `${Math.ceil(remainingSec / 60)}m`
      : `${remainingSec}s`

  return (
    <div className="safe-top shrink-0 border-b border-amber-700/40 bg-amber-900/30 text-amber-100">
      <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2 text-xs md:px-6">
        <span className="flex-1">
          Server is throttled — auto-refresh paused for {label}.
        </span>
        <button
          type="button"
          onClick={() => manualClose()}
          className="rounded-md border border-amber-600/60 px-2 py-1 text-amber-100 hover:bg-amber-900/40"
        >
          Retry now
        </button>
      </div>
    </div>
  )
}
