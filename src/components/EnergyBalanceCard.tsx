import { Activity, ArrowDown, ArrowUp, Minus, RefreshCw, Scale } from 'lucide-react'
import { useEnergyData } from '../lib/health/useEnergyData'
import { averageBalance, formatGoal, type AverageBalance } from '../lib/health/energy-balance'
import { health, type WeightSample } from '../lib/health'
import { isHealthNativePlatform, setHealthConnected } from '../lib/health/connection'
import { useState } from 'react'

/**
 * Energy Balance — In (consumed) · Out (active + basal) · Net, colour-coded
 * against the daily goal. Driven by a single `range`:
 *   day   → today
 *   week  → 7-day average
 *   month → 30-day average
 *
 * Two consumers: the Diary header passes the selected tab's range (full
 * layout, replaces the old Week Summary card); the Chat header passes
 * range="day" compact. Energy In + macros always render (diary data, works on
 * web); Out/Net/weight need HealthKit. Basal carries Out without a wearable,
 * and active 0 is labelled honestly. Append ?energyDemo=1 to preview on web.
 */

const TONE_TEXT = { emerald: 'text-emerald-400', amber: 'text-amber-400', rose: 'text-rose-400' } as const

type Range = 'day' | 'week' | 'month'
const RANGE_DAYS: Record<Range, number> = { day: 1, week: 7, month: 30 }

export function EnergyBalanceCard({ range, compact = false }: { range: Range; compact?: boolean }) {
  // Diary fetches 30d once and slices per tab (instant tab switches); the
  // compact Chat card only needs today.
  const windowDays = compact ? 1 : 30
  const data = useEnergyData(windowDays)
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

  const { days, weightSeries, goal } = data
  const n = RANGE_DAYS[range]
  const windowSlice = days.slice(-n)
  const startDay = windowSlice[0]?.day ?? ''
  const kgInWindow = weightSeries.filter((w) => w.date.slice(0, 10) >= startDay).map((w) => w.kg)
  const summary = averageBalance(windowSlice, kgInWindow, goal)
  const currentWeight = weightSeries.length ? weightSeries[weightSeries.length - 1] : null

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

      {compact ? (
        <CompactBody summary={summary} />
      ) : (
        <FullBody
          range={range}
          summary={summary}
          currentWeight={currentWeight}
          weightSeries={weightSeries.filter((w) => w.date.slice(0, 10) >= startDay)}
        />
      )}

      {/* Connect CTA — only when HealthKit data is entirely absent. */}
      {summary.avgBurned == null && !data.loading && (
        <NotConnected
          isNative={isHealthNativePlatform()}
          available={data.available}
          connecting={connecting}
          onConnect={connect}
        />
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
    </section>
  )
}

// ── Full layout (Diary) ──────────────────────────────────────────────────────

function FullBody({
  range,
  summary,
  currentWeight,
  weightSeries,
}: {
  range: Range
  summary: AverageBalance
  currentWeight: WeightSample | null
  weightSeries: WeightSample[]
}) {
  const n = RANGE_DAYS[range]
  const isAvg = range !== 'day'
  const netKnown = summary.avgNet != null
  const outKnown = summary.avgBurned != null

  return (
    <div className="mt-2">
      <p className="text-[11px] text-slate-500">{loggedSubtitle(range, summary)}</p>

      {/* Hero: Net */}
      {netKnown ? (
        <div className="mt-2 flex items-end gap-2">
          <NetIcon net={summary.avgNet as number} tone={summary.tone} />
          <span className={`font-mono text-4xl font-bold leading-none tabular-nums ${toneText(summary.tone)}`}>
            {fmtSigned(summary.avgNet as number)}
          </span>
          <span className="pb-1 text-xs text-slate-500">kcal net{isAvg ? ' / day' : ''}</span>
        </div>
      ) : null}
      {netKnown && summary.netDays < n && summary.netDays > 0 && (
        <p className="mt-1 text-[10px] text-slate-600">Based on {summary.netDays} of {n} days</p>
      )}

      {/* In · Out */}
      <div className="mt-3 grid grid-cols-2 gap-3">
        <Metric label={isAvg ? 'In / day' : 'In'} value={summary.avgConsumed} unit="kcal" />
        {outKnown ? (
          <Metric
            label={isAvg ? 'Out / day' : 'Out'}
            value={summary.avgBurned}
            unit="kcal"
            sub={summary.hasActive ? undefined : 'Basal only'}
          />
        ) : (
          <div className="rounded-md border border-dashed border-slate-800 px-2 py-2 text-center text-[10px] leading-tight text-slate-500">
            Connect Apple Health to see calories burned
          </div>
        )}
      </div>

      {/* Macros */}
      {summary.avgProtein != null && (
        <p className="mt-3 text-xs text-slate-400">
          <span className="text-slate-500">{isAvg ? 'Avg macros: ' : 'Macros: '}</span>
          <span className="font-mono tabular-nums text-slate-200">
            {Math.round(summary.avgProtein)}P · {Math.round(summary.avgCarbs ?? 0)}C ·{' '}
            {Math.round(summary.avgFat ?? 0)}F
          </span>
        </p>
      )}

      {/* Weight */}
      {currentWeight && (
        <div className="mt-3 flex items-center justify-between border-t border-slate-800/40 pt-3">
          <span className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-slate-500">
            <Scale size={12} strokeWidth={1.75} /> Weight
          </span>
          <div className="flex items-center gap-3">
            {weightSeries.length >= 2 && <WeightSparkline series={weightSeries} />}
            <span className="font-mono text-sm tabular-nums text-slate-200">
              {health.kgToLb(currentWeight.kg).toFixed(1)} lb
            </span>
            {isAvg && summary.weightDeltaKg != null && (
              <span
                className={`font-mono text-xs tabular-nums ${
                  summary.weightDeltaKg < 0 ? 'text-emerald-400' : summary.weightDeltaKg > 0 ? 'text-amber-400' : 'text-slate-500'
                }`}
              >
                {fmtSigned(Math.round(summary.weightDeltaKg * 2.2046226218 * 10) / 10)} lb
              </span>
            )}
          </div>
        </div>
      )}

      {outKnown && !summary.hasActive && (
        <p className="mt-2 text-[11px] leading-snug text-slate-600">
          Out is basal only — active energy needs a worn Apple Watch or similar. Basal is calculated from
          your Health profile.
        </p>
      )}
    </div>
  )
}

function loggedSubtitle(range: Range, s: AverageBalance): string {
  if (range === 'day') return 'Today'
  const n = RANGE_DAYS[range]
  return `${s.loggedDays} of ${n} days logged`
}

// ── Compact layout (Chat) ────────────────────────────────────────────────────

function CompactBody({ summary }: { summary: AverageBalance }) {
  return (
    <div className="mt-3 grid grid-cols-3 gap-2">
      <BigStat label="In" value={summary.avgConsumed} unit="kcal" />
      <BigStat label="Out" value={summary.avgBurned} unit="kcal" />
      <BigStat
        label="Net"
        value={summary.avgNet}
        unit="kcal"
        signed
        tone={summary.tone ? toneText(summary.tone) : undefined}
      />
    </div>
  )
}

// ── Shared bits ──────────────────────────────────────────────────────────────

function toneText(tone: AverageBalance['tone']): string {
  return tone ? TONE_TEXT[tone] : 'text-slate-100'
}

function fmtSigned(v: number): string {
  return `${v > 0 ? '+' : ''}${v}`
}

function NetIcon({ net, tone }: { net: number; tone: AverageBalance['tone'] }) {
  const cls = toneText(tone)
  if (net > 25) return <ArrowUp size={26} strokeWidth={2.25} className={cls} aria-label="surplus" />
  if (net < -25) return <ArrowDown size={26} strokeWidth={2.25} className={cls} aria-label="deficit" />
  return <Minus size={26} strokeWidth={2.25} className={cls} aria-label="at target" />
}

function Metric({
  label,
  value,
  unit,
  sub,
}: {
  label: string
  value: number | null
  unit: string
  sub?: string
}) {
  return (
    <div className="rounded-md border border-slate-800/60 bg-slate-950/50 px-3 py-2">
      <div className="text-[10px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className="font-mono text-lg font-semibold tabular-nums text-slate-100">
        {value != null ? Math.round(value) : '—'}
        <span className="ml-1 text-[10px] font-normal text-slate-600">{unit}</span>
      </div>
      {sub && <div className="text-[10px] text-slate-600">{sub}</div>}
    </div>
  )
}

function BigStat({
  label,
  value,
  unit,
  signed,
  tone,
}: {
  label: string
  value: number | null
  unit: string
  signed?: boolean
  tone?: string
}) {
  const display = value == null ? '—' : signed ? fmtSigned(Math.round(value)) : `${Math.round(value)}`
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

function NotConnected({
  isNative,
  available,
  connecting,
  onConnect,
}: {
  isNative: boolean
  available: boolean | null
  connecting: boolean
  onConnect: () => void
}) {
  // Web / PWA: HealthKit doesn't exist in Safari. Never show a dead Connect
  // button — explain why and link to the iOS app install page (same-origin,
  // works in browser + PWA).
  if (!isNative) {
    return (
      <div className="mt-3 rounded-md border border-dashed border-slate-800 px-3 py-3 text-center">
        <p className="text-[11px] leading-snug text-slate-500">
          Calories burned come from Apple Health, which only works in the Calorie Tracker iOS app —
          Safari can&apos;t read HealthKit.
        </p>
        <a
          href="/ios/"
          className="mt-2 inline-block rounded-md bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-900 hover:bg-white"
        >
          Install the iOS app
        </a>
      </div>
    )
  }
  // Native iOS shell: real Connect flow. `available === null` is the brief
  // HealthKit-availability probe; show a Checking… state rather than a button
  // that no-ops.
  return (
    <div className="mt-3 text-center">
      <button
        type="button"
        onClick={onConnect}
        disabled={connecting || available === null}
        className="rounded-md bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-900 hover:bg-white disabled:bg-slate-800 disabled:text-slate-500"
      >
        {connecting ? 'Connecting…' : available === null ? 'Checking…' : 'Connect Apple Health'}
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
