import { useState } from 'react'
import { Activity, RefreshCw, Scale } from 'lucide-react'
import { useEnergyBalance } from '../lib/health/useEnergyBalance'
import { formatGoal, statusLabel, type EnergyBalance } from '../lib/health/energy-balance'
import { health, type WeightSample } from '../lib/health'
import { setHealthConnected } from '../lib/health/connection'

/**
 * Energy Balance — the dashboard centerpiece (Phase 3).
 *
 * In (consumed) · Out (active + basal burned) · Net, colour-coded against the
 * user's daily goal. Energy In always renders (diary data, works on web); Out
 * and Net need HealthKit, so off-device / not-connected the card still shows In
 * and a Connect CTA instead of going blank. Basal is the load-bearing number
 * for users without a wearable — active is labelled honestly so a 0 reads as
 * "no wearable", not "you didn't move".
 *
 * Append ?energyDemo=1 to preview populated numbers on web.
 */

const TONE_TEXT = { emerald: 'text-emerald-400', amber: 'text-amber-400', rose: 'text-rose-400' } as const
const TONE_BG = { emerald: 'bg-emerald-500', amber: 'bg-amber-500', rose: 'bg-rose-500' } as const

export function EnergyBalanceCard() {
  const data = useEnergyBalance()
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(null)

  async function connect() {
    setConnecting(true)
    setConnectError(null)
    try {
      const { granted } = await health.requestAuthorization()
      if (granted) {
        setHealthConnected(true)
        data.refresh()
      } else {
        setConnectError('Apple Health authorization was not granted.')
      }
    } catch (e) {
      setConnectError(e instanceof Error ? e.message : String(e))
    } finally {
      setConnecting(false)
    }
  }

  const { balance, consumed, energy, goal, available, connected, weight, weightSeries } = data
  const outKnown = energy != null

  return (
    <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-slate-100">
          <Activity size={15} strokeWidth={1.75} />
          Energy Balance
        </h2>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-slate-800/70 px-2 py-0.5 text-[10px] uppercase tracking-wide text-slate-400">
            {formatGoal(goal)}
          </span>
          <button
            type="button"
            onClick={() => data.refresh()}
            aria-label="Refresh"
            className="relative flex h-6 w-6 items-center justify-center rounded-md text-slate-500 before:absolute before:-inset-2 hover:bg-slate-800 hover:text-slate-200"
          >
            <RefreshCw size={13} strokeWidth={1.75} className={data.loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* In · Out · Net */}
      <div className="mt-3 grid grid-cols-3 gap-2">
        <BigStat label="In" value={consumed != null ? Math.round(consumed) : null} unit="kcal" />
        <BigStat
          label="Out"
          value={outKnown ? Math.round(energy!.active + energy!.basal) : null}
          unit="kcal"
          placeholder={outKnown ? undefined : '—'}
        />
        <BigStat
          label="Net"
          value={balance ? balance.net : null}
          unit="kcal"
          signed
          tone={balance ? TONE_TEXT[balance.tone] : undefined}
          placeholder={balance ? undefined : '—'}
        />
      </div>

      {balance ? (
        <>
          <GoalBar balance={balance} />
          <div className="mt-2 flex items-center justify-between">
            <span className={`text-xs font-medium ${TONE_TEXT[balance.tone]}`}>
              {statusLabel(balance, goal)}
            </span>
            <span className="font-mono text-[11px] tabular-nums text-slate-500">
              {Math.round(energy!.active)} active + {Math.round(energy!.basal)} basal
            </span>
          </div>
          <p className="mt-1.5 text-[11px] leading-snug text-slate-600">
            {energy!.active === 0
              ? 'Active energy is 0 — that needs a worn Apple Watch or similar. Basal is calculated from your Health profile.'
              : 'Active energy needs a worn wearable; basal is calculated from your Health profile.'}
          </p>
        </>
      ) : (
        <NotConnected available={available} connecting={connecting} onConnect={connect} />
      )}

      {connectError && (
        <div className="mt-3 rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-[11px] text-rose-300">
          {connectError}
          <span className="mt-1 block text-rose-300/70">
            If you denied access, re-enable it in iOS Settings → Privacy &amp; Security → Health → Calorie
            Tracker.
          </span>
        </div>
      )}

      {/* Weight trend row */}
      {connected && (weight || weightSeries.length > 0) && (
        <div className="mt-3 flex items-center justify-between border-t border-slate-800/40 pt-3">
          <span className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-slate-500">
            <Scale size={12} strokeWidth={1.75} /> Weight
          </span>
          <div className="flex items-center gap-3">
            <WeightSparkline series={weightSeries} />
            <span className="font-mono text-sm tabular-nums text-slate-200">
              {weight ? `${health.kgToLb(weight.kg).toFixed(1)} lb` : '—'}
            </span>
          </div>
        </div>
      )}
    </section>
  )
}

function BigStat({
  label,
  value,
  unit,
  signed,
  tone,
  placeholder,
}: {
  label: string
  value: number | null
  unit: string
  signed?: boolean
  tone?: string
  placeholder?: string
}) {
  const display =
    value == null
      ? (placeholder ?? '—')
      : signed
        ? `${value > 0 ? '+' : ''}${value}`
        : `${value}`
  return (
    <div className="rounded-md border border-slate-800/60 bg-slate-950/50 px-2 py-2 text-center">
      <div className="text-[10px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`font-mono text-xl font-semibold tabular-nums ${tone ?? 'text-slate-100'}`}>
        {display}
      </div>
      <div className="text-[10px] text-slate-600">{unit}</div>
    </div>
  )
}

/**
 * Horizontal scale from deep deficit (left) to surplus (right) with a tick at
 * the goal target and a dot at today's net. Clamped to ±1500 kcal.
 */
function GoalBar({ balance }: { balance: EnergyBalance }) {
  const MIN = -1500
  const MAX = 1500
  const pct = (x: number) => Math.max(0, Math.min(100, ((x - MIN) / (MAX - MIN)) * 100))
  const netPct = pct(balance.net)
  const targetPct = pct(balance.targetNet)
  return (
    <div className="mt-3">
      <div className="relative h-2 rounded-full bg-slate-800">
        {/* zero marker */}
        <div className="absolute top-[-2px] bottom-[-2px] w-px bg-slate-600/70" style={{ left: `${pct(0)}%` }} />
        {/* goal target marker */}
        <div
          className="absolute top-[-3px] bottom-[-3px] w-0.5 rounded bg-slate-300"
          style={{ left: `${targetPct}%` }}
          aria-label="goal"
        />
        {/* current net dot */}
        <div
          className={`absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-slate-950 ${TONE_BG[balance.tone]}`}
          style={{ left: `${netPct}%` }}
        />
      </div>
      <div className="mt-1 flex justify-between text-[9px] uppercase tracking-wide text-slate-600">
        <span>deficit</span>
        <span>goal</span>
        <span>surplus</span>
      </div>
    </div>
  )
}

function NotConnected({
  available,
  connecting,
  onConnect,
}: {
  available: boolean | null
  connecting: boolean
  onConnect: () => void
}) {
  if (available === false) {
    return (
      <p className="mt-3 rounded-md border border-dashed border-slate-800 px-3 py-3 text-center text-[11px] text-slate-500">
        Connect Apple Health in the iOS app to see calories burned and your net balance.
      </p>
    )
  }
  return (
    <div className="mt-3 rounded-md border border-dashed border-slate-800 px-3 py-3 text-center">
      <p className="text-[11px] text-slate-500">
        Connect Apple Health to see calories burned (active + basal) and your daily net balance.
      </p>
      <button
        type="button"
        onClick={onConnect}
        disabled={connecting || available === null}
        className="mt-2 rounded-md bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-900 hover:bg-white disabled:bg-slate-800 disabled:text-slate-500"
      >
        {connecting ? 'Connecting…' : 'Connect Apple Health'}
      </button>
    </div>
  )
}

function WeightSparkline({ series }: { series: WeightSample[] }) {
  if (series.length < 2) return null
  const kgs = series.map((s) => s.kg)
  const min = Math.min(...kgs)
  const max = Math.max(...kgs)
  const span = max - min || 1
  const W = 64
  const H = 20
  const pts = series
    .map((s, i) => {
      const x = (i / (series.length - 1)) * W
      const y = H - ((s.kg - min) / span) * H
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="overflow-visible" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.25" className="text-slate-400" />
    </svg>
  )
}
