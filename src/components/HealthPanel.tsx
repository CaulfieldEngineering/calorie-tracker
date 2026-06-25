import { useCallback, useEffect, useState } from 'react'
import { Activity, RefreshCw } from 'lucide-react'
import {
  health,
  type HealthAuthStatus,
  type NutritionSample,
  type WeightSample,
  type WriteMetric,
} from '../lib/health'
import { listEntries } from '../lib/api'
import { localDate, parseEntryDateTime } from '../lib/time'

/**
 * Apple Health panel (first testable milestone of the HealthKit integration —
 * see docs/APPLE_HEALTH_INTEGRATION.md).
 *
 * Exercises the whole native bridge end-to-end on-device: authorize, READ
 * (latest weight + today's active/basal energy), and WRITE (push today's
 * logged meals as nutrition samples). No server persistence yet — this proves
 * the bridge talks to HealthKit before the WeightSamples/EnergyDaily tables
 * and auto-sync land. Renders an "iOS app only" note on web/PWA.
 */

const CONNECTED_KEY = 'health.connected.v1'
const LAST_SYNC_KEY = 'health.lastSyncAt.v1'

function startOfToday(): Date {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

export function HealthPanel() {
  const [available, setAvailable] = useState<boolean | null>(null)
  const [connected, setConnected] = useState(false)
  const [writeStatus, setWriteStatus] = useState<Record<WriteMetric, HealthAuthStatus> | null>(null)
  const [weight, setWeight] = useState<WeightSample | null>(null)
  const [burned, setBurned] = useState<{ active: number; basal: number } | null>(null)
  const [consumed, setConsumed] = useState<number | null>(null)
  const [lastSync, setLastSync] = useState<number | null>(() => {
    const raw = localStorage.getItem(LAST_SYNC_KEY)
    return raw ? Number(raw) : null
  })
  const [connecting, setConnecting] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [pushResult, setPushResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadData = useCallback(async () => {
    setError(null)
    try {
      const since = new Date()
      since.setDate(since.getDate() - 90)
      const [weights, energy, entries] = await Promise.all([
        health.readWeight(since),
        health.readEnergy(startOfToday()),
        listEntries({ from: localDate(), to: localDate() }),
      ])
      setWeight(weights.length ? weights[weights.length - 1] : null)
      const active = energy.active.reduce((s, d) => s + d.kcal, 0)
      const basal = energy.basal.reduce((s, d) => s + d.kcal, 0)
      setBurned({ active, basal })
      setConsumed(entries.reduce((s, e) => s + (e.Calories ?? 0), 0))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  // On mount: probe availability + write status; auto-load if already connected.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const av = await health.isAvailable()
      if (cancelled) return
      setAvailable(av)
      if (!av) return
      const ws = await health.getWriteStatus()
      if (cancelled) return
      setWriteStatus(ws)
      const wasConnected =
        localStorage.getItem(CONNECTED_KEY) === '1' ||
        Object.values(ws).some((s) => s === 'granted')
      setConnected(wasConnected)
      if (wasConnected) void loadData()
    })()
    return () => {
      cancelled = true
    }
  }, [loadData])

  async function connect() {
    setConnecting(true)
    setError(null)
    try {
      const { granted } = await health.requestAuthorization()
      if (granted) {
        localStorage.setItem(CONNECTED_KEY, '1')
        setConnected(true)
        setWriteStatus(await health.getWriteStatus())
        await loadData()
      } else {
        setError('Apple Health authorization was not granted.')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setConnecting(false)
    }
  }

  async function syncNow() {
    setSyncing(true)
    setError(null)
    setPushResult(null)
    try {
      // PUSH: today's logged meals -> Apple Health nutrition samples.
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
      setPushResult(
        written > 0
          ? `Pushed ${written} meal${written === 1 ? '' : 's'} to Apple Health.`
          : 'No meals to push for today.',
      )
      const now = Date.now()
      localStorage.setItem(LAST_SYNC_KEY, String(now))
      setLastSync(now)
      // PULL: refresh the displayed read data.
      await loadData()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSyncing(false)
    }
  }

  // ── Render ──────────────────────────────────────────────────────────────

  if (available === false) {
    return (
      <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5">
        <h2 className="text-sm font-semibold tracking-tight text-slate-100">Apple Health</h2>
        <p className="mt-1 text-xs text-slate-500">
          Available only in the iOS app. Install from Settings → Check for iOS updates.
        </p>
      </section>
    )
  }

  const totalBurned = burned ? Math.round(burned.active + burned.basal) : null
  const net =
    consumed != null && totalBurned != null ? Math.round(consumed - totalBurned) : null

  return (
    <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-slate-100">
          <Activity size={15} strokeWidth={1.75} /> Apple Health
        </h2>
        {connected && (
          <button
            type="button"
            onClick={() => void syncNow()}
            disabled={syncing}
            className="relative flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-300 transition-colors before:absolute before:-inset-1.5 before:content-[''] hover:border-slate-700 hover:text-slate-100 disabled:opacity-50"
          >
            <RefreshCw size={13} strokeWidth={1.75} className={syncing ? 'animate-spin' : ''} />
            {syncing ? 'Syncing' : 'Sync now'}
          </button>
        )}
      </div>

      {!connected ? (
        <div className="mt-3">
          <p className="text-xs text-slate-500">
            Connect to push your logged meals to Apple Health and read your weight and
            calories burned.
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
          <div className="grid grid-cols-3 gap-2 text-center">
            <Stat
              label="Weight"
              value={weight ? `${health.kgToLb(weight.kg).toFixed(1)}` : '—'}
              unit={weight ? 'lb' : ''}
            />
            <Stat label="Burned" value={totalBurned != null ? `${totalBurned}` : '—'} unit="kcal" />
            <Stat
              label="Net today"
              value={net != null ? `${net > 0 ? '+' : ''}${net}` : '—'}
              unit="kcal"
              tone={net != null ? (net > 0 ? 'rose' : 'emerald') : undefined}
            />
          </div>
          {burned && (
            <p className="text-center text-[11px] text-slate-600">
              {Math.round(burned.active)} active + {Math.round(burned.basal)} basal
              {weight ? ` · weight from ${formatDay(weight.date)}` : ''}
            </p>
          )}
          {pushResult && <p className="text-xs text-emerald-400">{pushResult}</p>}
          {lastSync && (
            <p className="text-[11px] text-slate-600">Last sync: {formatWhen(lastSync)}</p>
          )}
          {writeStatus && (
            <p className="text-[11px] text-slate-600">
              Write access:{' '}
              {Object.values(writeStatus).every((s) => s === 'granted')
                ? 'granted'
                : Object.entries(writeStatus)
                    .map(([k, s]) => `${k}: ${s}`)
                    .join(', ')}
            </p>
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

function Stat({
  label,
  value,
  unit,
  tone,
}: {
  label: string
  value: string
  unit: string
  tone?: 'rose' | 'emerald'
}) {
  const color =
    tone === 'rose' ? 'text-rose-400' : tone === 'emerald' ? 'text-emerald-400' : 'text-slate-100'
  return (
    <div className="rounded-md border border-slate-800/60 bg-slate-950/60 px-2 py-2">
      <div className="text-[10px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`font-mono text-lg tabular-nums ${color}`}>{value}</div>
      <div className="text-[10px] text-slate-600">{unit}</div>
    </div>
  )
}

function formatDay(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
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
