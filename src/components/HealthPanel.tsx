import { useCallback, useEffect, useState } from 'react'
import { Activity, RefreshCw } from 'lucide-react'
import {
  health,
  type HealthAuthStatus,
  type NutritionSample,
  type WriteMetric,
} from '../lib/health'
import {
  isHealthConnected,
  setHealthConnected,
  getHealthLastSync,
  setHealthLastSync,
} from '../lib/health/connection'
import { listEntries } from '../lib/api'
import { localDate, parseEntryDateTime } from '../lib/time'

/**
 * Apple Health — plumbing only (Phase 3).
 *
 * The In/Out/Net view moved to the Energy Balance dashboard card on the Diary
 * (Joe: "Settings is not the best spot for health metrics"). This panel is just
 * the connection controls: Connect / Connected + last-sync / Sync now /
 * Disconnect, with per-metric grant status tucked into a Details disclosure.
 * Renders an "iOS app only" note on web/PWA.
 */

export function HealthPanel() {
  const [available, setAvailable] = useState<boolean | null>(null)
  const [connected, setConnected] = useState(false)
  const [writeStatus, setWriteStatus] = useState<Record<WriteMetric, HealthAuthStatus> | null>(null)
  const [lastSync, setLastSync] = useState<number | null>(() => getHealthLastSync())
  const [connecting, setConnecting] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncResult, setSyncResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const av = await health.isAvailable()
      if (cancelled) return
      setAvailable(av)
      if (!av) return
      const ws = await health.getWriteStatus()
      if (cancelled) return
      setWriteStatus(ws)
      setConnected(isHealthConnected() || Object.values(ws).some((s) => s === 'granted'))
    })()
    return () => {
      cancelled = true
    }
  }, [])

  async function connect() {
    setConnecting(true)
    setError(null)
    try {
      const { granted } = await health.requestAuthorization()
      if (granted) {
        setHealthConnected(true)
        setConnected(true)
        setWriteStatus(await health.getWriteStatus())
      } else {
        setError('Apple Health authorization was not granted.')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setConnecting(false)
    }
  }

  const syncNow = useCallback(async () => {
    setSyncing(true)
    setError(null)
    setSyncResult(null)
    try {
      // Push today's logged meals → Apple Health nutrition samples.
      const entries = await listEntries({ from: localDate(), to: localDate() })
      const samples: NutritionSample[] = entries
        .filter((e) => (e.Calories ?? 0) > 0 || (e.Protein_g ?? 0) > 0)
        .map((e) => ({
          id: String(e.Id ?? ''),
          date: parseEntryDateTime(e.DateTime).toISOString(),
          calories: e.Calories ?? undefined,
          protein: e.Protein_g ?? undefined,
          carbs: e.Carbs_g ?? undefined,
          fat: e.Fat_g ?? undefined,
        }))
      const { written } = await health.writeNutrition(samples)
      const now = Date.now()
      setHealthLastSync(now)
      setLastSync(now)
      setSyncResult(
        written > 0 ? `Pushed ${written} meal${written === 1 ? '' : 's'} to Apple Health.` : 'Up to date.',
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSyncing(false)
    }
  }, [])

  function disconnect() {
    if (!confirm('Disconnect Apple Health? The app stops reading and writing your health data on this device.')) {
      return
    }
    setHealthConnected(false)
    setConnected(false)
    setSyncResult(null)
    // Note: stored weight/energy rows clear with the Phase 4 server sync
    // endpoints; for now this just stops local reads/writes.
  }

  if (available === false) {
    return (
      <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-slate-100">
          <Activity size={15} strokeWidth={1.75} /> Apple Health
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Available only in the iOS app — Safari can&apos;t read HealthKit. The Energy Balance card
          needs the iOS app to read calories burned and weight.
        </p>
        <a
          href="/ios/"
          className="mt-3 inline-block rounded-md bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-900 hover:bg-white"
        >
          Install the iOS app
        </a>
      </section>
    )
  }

  return (
    <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-slate-100">
          <Activity size={15} strokeWidth={1.75} /> Apple Health
        </h2>
        {connected && (
          <span className="rounded-full bg-emerald-950/40 px-2 py-0.5 text-[10px] uppercase tracking-wide text-emerald-400">
            Connected
          </span>
        )}
      </div>

      {!connected ? (
        <div className="mt-3">
          <p className="text-xs text-slate-500">
            Connect to push your logged meals to Apple Health and read your weight and calories burned
            for the Energy Balance card.
          </p>
          <button
            type="button"
            onClick={() => void connect()}
            disabled={connecting || available === null}
            className="mt-3 rounded-md bg-slate-100 px-4 py-2 text-sm font-medium text-slate-900 hover:bg-white disabled:bg-slate-800 disabled:text-slate-500"
          >
            {connecting ? 'Connecting…' : 'Connect Apple Health'}
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[11px] text-slate-500">
              {lastSync ? `Last sync: ${formatWhen(lastSync)}` : 'Not synced yet'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void syncNow()}
                disabled={syncing}
                className="relative flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-300 transition-colors before:absolute before:-inset-1.5 hover:border-slate-700 hover:text-slate-100 disabled:opacity-50"
              >
                <RefreshCw size={13} strokeWidth={1.75} className={syncing ? 'animate-spin' : ''} />
                {syncing ? 'Syncing' : 'Sync now'}
              </button>
              <button
                type="button"
                onClick={disconnect}
                className="rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-400 transition-colors hover:border-rose-900/60 hover:text-rose-300"
              >
                Disconnect
              </button>
            </div>
          </div>

          {syncResult && <p className="text-xs text-emerald-400">{syncResult}</p>}

          {writeStatus && (
            <details className="text-[11px] text-slate-500">
              <summary className="cursor-pointer select-none text-slate-400 hover:text-slate-200">
                Details
              </summary>
              <div className="mt-2 space-y-1">
                <p className="text-slate-500">Write access (push to Apple Health):</p>
                <ul className="grid grid-cols-2 gap-x-4 gap-y-0.5">
                  {Object.entries(writeStatus).map(([metric, status]) => (
                    <li key={metric} className="flex items-center justify-between">
                      <span className="text-slate-400">{metric}</span>
                      <span className={statusTone(status)}>{status}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-slate-600">
                  iOS doesn&apos;t report read access. If weight or calories burned look missing, check
                  iOS Settings → Privacy &amp; Security → Health → Calorie Tracker.
                </p>
              </div>
            </details>
          )}
        </div>
      )}

      {error && (
        <div className="mt-3 rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}
    </section>
  )
}

function statusTone(status: HealthAuthStatus): string {
  return status === 'granted'
    ? 'text-emerald-400'
    : status === 'denied'
      ? 'text-rose-400'
      : 'text-slate-500'
}

function formatWhen(ms: number): string {
  const d = new Date(ms)
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}
