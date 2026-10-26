import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import {
  DEVICE_UNPAIRED_EVENT,
  enrollDevice,
  ensureEnrolled,
  formatDeviceCode,
  getDeviceId,
  getDeviceKey,
} from '../lib/device-auth'

/**
 * Device pairing gate (2026-10-26 lockdown, see src/lib/device-auth.ts).
 *
 * Renders the app normally. On first load without a key it enrolls the
 * device in the background (succeeds automatically until the server
 * enforces). It only takes over the screen when the server says this
 * device isn't paired: then it shows the device code to read to Claude
 * and a field for the one-time approval code.
 */
export function DeviceGate({ children }: { children: ReactNode }) {
  const [needsPairing, setNeedsPairing] = useState(false)

  useEffect(() => {
    let cancelled = false
    if (!getDeviceKey()) {
      void ensureEnrolled().then((r) => {
        if (!cancelled && r === 'approval_required') setNeedsPairing(true)
      })
    }
    const onUnpaired = () => setNeedsPairing(true)
    window.addEventListener(DEVICE_UNPAIRED_EVENT, onUnpaired)
    return () => {
      cancelled = true
      window.removeEventListener(DEVICE_UNPAIRED_EVENT, onUnpaired)
    }
  }, [])

  if (needsPairing) return <PairingScreen />
  return <>{children}</>
}

function PairingScreen() {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const deviceCode = formatDeviceCode(getDeviceId())

  async function retryAuto() {
    setBusy(true)
    setError(null)
    const r = await enrollDevice()
    setBusy(false)
    if (r === 'ok') window.location.reload()
    else setError(r === 'error' ? 'Could not reach the server. Try again.' : 'This device needs an approval code.')
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (busy || !code.trim()) return
    setBusy(true)
    setError(null)
    const r = await enrollDevice(code.trim())
    setBusy(false)
    if (r === 'ok') {
      window.location.reload()
      return
    }
    setError(r === 'wrong_code' ? "That code doesn't match this device." : 'Could not reach the server. Try again.')
  }

  return (
    <div className="flex h-full items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-5 rounded-lg border border-slate-800 bg-slate-900/60 p-6 shadow-xl">
        <header className="space-y-1 text-center">
          <h1 className="text-lg font-semibold tracking-tight text-slate-100">Pair this device</h1>
          <p className="text-xs text-slate-500">
            Give Claude this device code, then enter the approval code it gives you. You only do this once per device.
          </p>
        </header>
        <div className="rounded-md border border-slate-800 bg-slate-950 px-3 py-3 text-center font-mono text-xl tracking-widest text-slate-100 select-all">
          {deviceCode}
        </div>
        {error && (
          <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">{error}</div>
        )}
        <form onSubmit={onSubmit} className="space-y-3">
          <label className="block text-xs text-slate-400">
            Approval code
            <input
              type="text"
              required
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              disabled={busy}
              className="mt-1 block w-full rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-center font-mono text-sm tracking-widest text-slate-100 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none"
              placeholder="XXXX-XXXX"
            />
          </label>
          <button
            type="submit"
            disabled={busy || code.trim().length === 0}
            className="w-full rounded-md bg-slate-100 px-4 py-2.5 text-sm font-medium text-slate-900 transition-colors hover:bg-white disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
          >
            {busy ? 'Pairing…' : 'Pair'}
          </button>
        </form>
        <button
          type="button"
          onClick={() => void retryAuto()}
          disabled={busy}
          className="w-full text-xs text-slate-500 underline-offset-2 hover:underline"
        >
          Try again without a code
        </button>
      </div>
    </div>
  )
}
