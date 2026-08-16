import { useCallback, useEffect, useState } from 'react'
import { Activity, RefreshCw } from 'lucide-react'
import { App as CapApp } from '@capacitor/app'
import {
  health,
  SCOPE_VERSION,
  type HealthAuthStatus,
  type HealthDiagnostics,
  type WriteMetric,
} from '../lib/health'
import {
  isHealthConnected,
  isHealthNativePlatform,
  setHealthConnected,
  getHealthLastSync,
  setHealthLastSync,
  getAckedScopeVersion,
  setAckedScopeVersion,
  runScopeMigration,
} from '../lib/health/connection'
import {
  backfillHistory,
  getLastSyncSummary,
  HEALTH_SYNC_EVENT,
  isShellTooOld,
  MANUAL_WINDOW_DAYS,
  resetSyncEngineState,
  syncNow as runSyncNow,
  type SyncSummary,
} from '../lib/health/sync-engine'
import {
  getDirtyDays,
  isAutoSyncEnabled,
  resetDayLedger,
  setAutoSyncEnabled,
} from '../lib/health/nutrition-sync'
import { reportError } from '../lib/errorReporter'

/**
 * Apple Health — plumbing + diagnostics (Phase 3 / connect-bug triage).
 *
 * The In/Out/Net view lives in the Energy Balance card. This panel is the
 * connection controls plus a **diagnostics block** so a "Connect does nothing"
 * report is never opaque: it shows the native build number and whether the
 * HealthPlugin actually responds. The #1 cause of a dead Connect button is an
 * installed app build that predates the plugin — the diagnostics make that
 * visible and tell the user to reinstall.
 */

export function HealthPanel() {
  const native = isHealthNativePlatform()
  const [connected, setConnected] = useState(false)
  const [writeStatus, setWriteStatus] = useState<Record<WriteMetric, HealthAuthStatus> | null>(null)
  const [lastSync, setLastSync] = useState<number | null>(() => getHealthLastSync())
  const [connecting, setConnecting] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncResult, setSyncResult] = useState<string | null>(null)
  const [autoSync, setAutoSync] = useState(() => isAutoSyncEnabled())
  const [summary, setSummary] = useState<SyncSummary | null>(() => getLastSyncSummary())
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [pendingDays, setPendingDays] = useState<number>(() => getDirtyDays().length)
  const [error, setError] = useState<string | null>(null)
  const [diag, setDiag] = useState<HealthDiagnostics | null>(null)
  const [buildInfo, setBuildInfo] = useState<string | null>(null)
  const [diagTick, setDiagTick] = useState(0)
  const [refreshingPerms, setRefreshingPerms] = useState(false)

  useEffect(() => {
    if (!native) return
    let cancelled = false
    void (async () => {
      const d = await health.diagnose()
      if (cancelled) return
      setDiag(d)
      try {
        const info = await CapApp.getInfo()
        if (!cancelled) setBuildInfo(`${info.version} (build ${info.build})`)
      } catch {
        // getInfo unavailable — leave build unknown.
      }
      if (d.pluginResponds && d.available) {
        const ws = await health.getWriteStatus()
        if (cancelled) return
        setWriteStatus(ws)
        const isConn = isHealthConnected() || Object.values(ws).some((s) => s === 'granted')
        setConnected(isConn)
        // Auto-heal: if this already-connected user authorized before a scope
        // was added (e.g. workoutType), re-request once so iOS prompts for the
        // new type. No-op for anyone already on the current scope version.
        if (isConn) {
          await runScopeMigration({
            stored: getAckedScopeVersion(),
            current: SCOPE_VERSION,
            native: true,
            available: true,
            connected: true,
            requestAuthorization: () => health.requestAuthorization(),
            persist: setAckedScopeVersion,
          })
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [native, diagTick])

  async function connect() {
    setConnecting(true)
    setError(null)
    try {
      const { granted } = await health.requestAuthorization()
      if (granted) {
        setHealthConnected(true)
        setConnected(true)
        // A fresh connect requests the current scope set — record it so the
        // auto-heal migration doesn't redundantly re-prompt on next mount.
        setAckedScopeVersion(SCOPE_VERSION)
        setWriteStatus(await health.getWriteStatus())
      } else {
        setError('Apple Health authorization was not granted.')
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg)
      // Capture in the bug system (same channel that caught #204) so a silent
      // native failure leaves a trace even if the user can't read the console.
      void reportError(`health connect failed: ${msg}`, {
        component: 'health-panel',
        detail: { flow: 'connect', buildInfo },
      })
    } finally {
      setConnecting(false)
    }
  }

  // Live status: the engine also runs on its own (entry changes, app resume),
  // so the panel listens rather than owning the result.
  useEffect(() => {
    function onSync(e: Event) {
      const s = (e as CustomEvent).detail as SyncSummary
      if (s?.running) {
        // Intermediate tick of a long run — update the counter, nothing else.
        setProgress({ done: s.daysReconciled, total: s.daysConsidered })
        return
      }
      setProgress(null)
      setSummary(s)
      setPendingDays(getDirtyDays().length)
      if (s?.ok && !s.skipped) {
        setHealthLastSync(s.at)
        setLastSync(s.at)
      }
    }
    window.addEventListener(HEALTH_SYNC_EVENT, onSync)
    return () => window.removeEventListener(HEALTH_SYNC_EVENT, onSync)
  }, [])

  const runSync = useCallback(
    async (mode: 'window' | 'backfill') => {
      setSyncing(true)
      setError(null)
      setSyncResult(null)
      try {
        const s = mode === 'backfill' ? await backfillHistory() : await runSyncNow()
        setProgress(null)
        setSummary(s)
        setPendingDays(getDirtyDays().length)
        if (s.skipped === 'shell-too-old') {
          setError('This app build is too old to sync meals. Reinstall the iOS app to enable it.')
        } else if (s.skipped === 'write-denied') {
          setError(
            'Apple Health is blocking writes. Open Health → Sharing → Apps → Calorie Tracker and allow nutrition.',
          )
        } else if (!s.ok) {
          setError(s.error ?? 'Sync failed.')
        } else {
          const now = Date.now()
          setHealthLastSync(now)
          setLastSync(now)
          setSyncResult(describeSync(s, mode))
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        setSyncing(false)
      }
    },
    [],
  )

  function toggleAutoSync() {
    const next = !autoSync
    setAutoSync(next)
    setAutoSyncEnabled(next)
    // Turning it back on shouldn't wait for the next meal — catch up now.
    if (next) void runSync('window')
  }

  // Self-serve safety hatch: force a re-request regardless of the stored scope
  // version, for when the auto-heal didn't run (or a scope grant was missed).
  // iOS only shows a sheet for types still undetermined.
  async function refreshPermissions() {
    setRefreshingPerms(true)
    setError(null)
    setSyncResult(null)
    try {
      await health.requestAuthorization()
      setAckedScopeVersion(SCOPE_VERSION)
      setWriteStatus(await health.getWriteStatus())
      setSyncResult('Apple Health permissions refreshed.')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setRefreshingPerms(false)
    }
  }

  function disconnect() {
    if (!confirm('Disconnect Apple Health? The app stops reading and writing your health data on this device.')) {
      return
    }
    setHealthConnected(false)
    setConnected(false)
    setSyncResult(null)
    setSummary(null)
    // Forget what we believe HealthKit holds. It's only ever a cache of native
    // state, and the user may delete the app's data in the Health app while
    // disconnected — so a later reconnect must re-check every day rather than
    // trust a stale ledger and skip them all as "unchanged".
    resetDayLedger()
    resetSyncEngineState()
  }

  // ── Web / PWA — HealthKit doesn't exist in the browser. ──────────────────
  if (!native) {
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

  // ── Native iOS shell ─────────────────────────────────────────────────────
  const pluginMissing = diag != null && !diag.pluginResponds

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

      {/* Diagnostics — always visible on native so a dead Connect is never opaque. */}
      <div className="mt-3 rounded-md border border-slate-800/60 bg-slate-950/50 px-3 py-2 text-[11px]">
        <div className="flex items-center justify-between">
          <span className="uppercase tracking-wide text-slate-500">Diagnostics</span>
          <button
            type="button"
            onClick={() => setDiagTick((n) => n + 1)}
            className="text-slate-500 hover:text-slate-200"
          >
            <RefreshCw size={12} strokeWidth={1.75} />
          </button>
        </div>
        <dl className="mt-1.5 space-y-0.5 font-mono tabular-nums text-slate-400">
          <DiagRow k="App build" v={buildInfo ?? '…'} />
          <DiagRow
            k="HealthKit plugin"
            v={diag == null ? '…' : diag.pluginResponds ? 'detected ✓' : 'not detected ✗'}
            tone={diag == null ? undefined : diag.pluginResponds ? 'ok' : 'bad'}
          />
          <DiagRow
            k="HealthKit on device"
            v={diag == null ? '…' : diag.available ? 'available ✓' : 'unavailable ✗'}
            tone={diag == null ? undefined : diag.available ? 'ok' : 'bad'}
          />
          {diag?.error && <DiagRow k="Error" v={diag.error} tone="bad" />}
        </dl>
      </div>

      {pluginMissing ? (
        <div className="mt-3 rounded-md border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          This app build is missing the HealthKit plugin — it predates the Apple Health feature.
          Reinstall the latest iOS app to enable Connect.
          <a
            href="/ios/"
            className="mt-2 inline-block rounded-md bg-amber-100 px-3 py-1.5 text-xs font-medium text-amber-950 hover:bg-white"
          >
            Reinstall the iOS app
          </a>
        </div>
      ) : !connected ? (
        <div className="mt-3">
          <p className="text-xs text-slate-500">
            Connect to push your logged meals to Apple Health and read your weight and calories burned
            for the Energy Balance card.
          </p>
          <button
            type="button"
            onClick={() => void connect()}
            disabled={connecting || diag == null}
            className="mt-3 rounded-md bg-slate-100 px-4 py-2 text-sm font-medium text-slate-900 hover:bg-white disabled:bg-slate-800 disabled:text-slate-500"
          >
            {connecting ? 'Connecting…' : diag == null ? 'Checking…' : 'Connect Apple Health'}
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          {/* The shell ships separately from the web app, so a current web
              build can be talking to an iOS build that has no reconcile
              method. Say so plainly rather than silently not syncing. */}
          {isShellTooOld() && (
            <div className="rounded-md border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
              Meal sync needs a newer iOS app build than the one installed.
              Reading (weight, calories burned) still works.
              <a
                href="/ios/"
                className="mt-2 inline-block rounded-md bg-amber-100 px-3 py-1.5 text-xs font-medium text-amber-950 hover:bg-white"
              >
                Reinstall the iOS app
              </a>
            </div>
          )}

          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-slate-300">Sync meals automatically</p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                {autoSync
                  ? 'Meals are written to Apple Health as you log, edit, or delete them.'
                  : 'Paused — meals only reach Apple Health when you tap Sync.'}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoSync}
              aria-label="Sync meals automatically"
              onClick={toggleAutoSync}
              className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors ${
                autoSync ? 'bg-emerald-600' : 'bg-slate-700'
              }`}
            >
              <span
                className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${
                  autoSync ? 'left-[1.125rem]' : 'left-0.5'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="text-[11px] text-slate-500">
              {lastSync ? `Last sync: ${formatWhen(lastSync)}` : 'Not synced yet'}
              {pendingDays > 0 && (
                <span className="text-amber-400">
                  {' '}
                  · {pendingDays} day{pendingDays === 1 ? '' : 's'} queued
                </span>
              )}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void runSync('window')}
                disabled={syncing}
                className="relative flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-300 transition-colors before:absolute before:-inset-1.5 hover:border-slate-700 hover:text-slate-100 disabled:opacity-50"
              >
                <RefreshCw size={13} strokeWidth={1.75} className={syncing ? 'animate-spin' : ''} />
                {syncing
                  ? progress
                    ? `${progress.done}/${progress.total}`
                    : 'Syncing'
                  : 'Sync'}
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

          {progress && !syncing && (
            <p className="text-xs text-slate-400">
              Syncing Apple Health — day {progress.done} of {progress.total}…
            </p>
          )}

          {syncResult && <p className="text-xs text-emerald-400">{syncResult}</p>}

          {summary && !summary.skipped && summary.failedDays.length > 0 && (
            <p className="text-xs text-amber-400">
              {summary.failedDays.length} day{summary.failedDays.length === 1 ? '' : 's'} couldn&apos;t
              sync — they stay queued and will retry.
            </p>
          )}

          {writeStatus && (
            <details className="text-[11px] text-slate-500">
              <summary className="cursor-pointer select-none text-slate-400 hover:text-slate-200">
                Write access
              </summary>
              <ul className="mt-2 grid grid-cols-2 gap-x-4 gap-y-0.5">
                {Object.entries(writeStatus).map(([metric, status]) => (
                  <li key={metric} className="flex items-center justify-between">
                    <span className="text-slate-400">{metric}</span>
                    <span className={statusTone(status)}>{status}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}

          <div className="space-y-2 border-t border-slate-800/40 pt-3">
            <button
              type="button"
              onClick={() => void refreshPermissions()}
              disabled={refreshingPerms}
              className="flex w-full items-center justify-between text-left text-[11px] text-slate-500 transition-colors hover:text-slate-300 disabled:opacity-50"
            >
              <span>
                Missing workouts or a new metric?{' '}
                <span className="text-slate-400">Refresh Apple Health permissions</span>
              </span>
              <RefreshCw
                size={12}
                strokeWidth={1.75}
                className={refreshingPerms ? 'animate-spin' : ''}
              />
            </button>
            {/* Routine syncing only looks at recent days. This is the repair
                + backfill tool: re-check every day since the first diary entry
                against Apple Health — filling in history from before the sync
                existed and clearing duplicates the old append-only sync left. */}
            <button
              type="button"
              onClick={() => void runSync('backfill')}
              disabled={syncing}
              className="flex w-full items-center justify-between text-left text-[11px] text-slate-500 transition-colors hover:text-slate-300 disabled:opacity-50"
            >
              <span>
                Backfill or repair?{' '}
                <span className="text-slate-400">Sync full history to Apple Health</span>
              </span>
              <RefreshCw size={12} strokeWidth={1.75} className={syncing ? 'animate-spin' : ''} />
            </button>
          </div>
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

function DiagRow({ k, v, tone }: { k: string; v: string; tone?: 'ok' | 'bad' }) {
  const color = tone === 'ok' ? 'text-emerald-400' : tone === 'bad' ? 'text-amber-400' : 'text-slate-300'
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-slate-500">{k}</dt>
      <dd className={`text-right ${color}`}>{v}</dd>
    </div>
  )
}

/**
 * Human summary of a sync run. Reports what changed rather than what was
 * considered — "checked 30 days" is noise; "added 2 meals, removed 1" is the
 * thing the user can verify in the Health app.
 */
function describeSync(s: SyncSummary, mode: 'window' | 'backfill'): string {
  const scope = mode === 'backfill' ? 'full history' : `last ${MANUAL_WINDOW_DAYS} days`
  const parts: string[] = []
  if (s.written > 0) parts.push(`added ${s.written} meal${s.written === 1 ? '' : 's'}`)
  if (s.deleted > 0) parts.push(`removed ${s.deleted}`)
  if (parts.length === 0) {
    return `Apple Health already matches your diary (${scope}).`
  }
  return `Apple Health updated — ${parts.join(', ')} (${scope}).`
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
