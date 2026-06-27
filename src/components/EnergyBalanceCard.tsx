import { useState } from 'react'
import { Activity, ChevronDown, RefreshCw, Scale } from 'lucide-react'
import { useEnergyData } from '../lib/health/useEnergyData'
import {
  averageBalance,
  dailyBalance,
  formatGoal,
  statusLabel,
  type AverageBalance,
  type DailyEnergy,
  type EnergyBalance,
  type EnergyGoal,
} from '../lib/health/energy-balance'
import { health, type WeightSample } from '../lib/health'
import { setHealthConnected } from '../lib/health/connection'

/**
 * Energy Balance — In (consumed) · Out (active + basal) · Net, colour-coded
 * against the daily goal. One component, two modes:
 *   - rangeMode="today"           → compact single-day card (Chat header)
 *   - rangeMode="today+averages"  → Today / 7-day / 30-day columns (Diary)
 *
 * Energy In always renders (diary data, works on web). Out/weight need
 * HealthKit, so off-device the card still shows In + a Connect CTA. Basal is
 * the load-bearing number without a wearable, and active 0 is labelled
 * honestly. Append ?energyDemo=1 to preview populated numbers on web.
 */

const TONE_TEXT = { emerald: 'text-emerald-400', amber: 'text-amber-400', rose: 'text-rose-400' } as const

type RangeMode = 'today' | 'today+averages'

export function EnergyBalanceCard({ rangeMode = 'today' }: { rangeMode?: RangeMode }) {
  const windowDays = rangeMode === 'today+averages' ? 30 : 1
  const data = useEnergyData(windowDays)
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<7 | 30 | null>(null)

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

  const { days, weightSeries, goal, available, connected } = data
  const today: DailyEnergy | null = days.length ? days[days.length - 1] : null
  const todayBal = today ? dailyBalance(today, goal) : null
  const consumedToday = today ? today.consumed : null
  const latestWeight = weightSeries.length ? weightSeries[weightSeries.length - 1] : null
  const hasAnyEnergy = days.some((d) => d.active != null)

  function kgWindow(n: number): number[] {
    if (!days.length) return []
    const startDay = days.slice(-n)[0].day
    return weightSeries.filter((w) => w.date.slice(0, 10) >= startDay).map((w) => w.kg)
  }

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

      {rangeMode === 'today' ? (
        <TodayView
          consumed={consumedToday}
          balance={todayBal}
          today={today}
          goal={goal}
          weight={latestWeight}
        />
      ) : (
        <AveragesView
          consumedToday={consumedToday}
          todayBal={todayBal}
          today={today}
          weekly={averageBalance(days.slice(-7), kgWindow(7), goal)}
          monthly={averageBalance(days, kgWindow(windowDays), goal)}
          days={days}
          goal={goal}
          latestWeight={latestWeight}
          expanded={expanded}
          onToggle={(n) => setExpanded((cur) => (cur === n ? null : n))}
        />
      )}

      {/* Honest active-energy caveat — shown whenever we have energy data. */}
      {hasAnyEnergy && (
        <p className="mt-2 text-[11px] leading-snug text-slate-600">
          {today && today.active === 0
            ? 'Active energy is 0 — that needs a worn Apple Watch or similar. Basal is from your Health profile.'
            : 'Active energy needs a worn wearable; basal is calculated from your Health profile.'}
        </p>
      )}

      {/* Connect CTA — when Out is unknown. In still shows above. */}
      {!hasAnyEnergy && !data.loading && (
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

      {/* Weight (today mode shows current; averages shows it per column). */}
      {rangeMode === 'today' && connected && (latestWeight || weightSeries.length > 0) && (
        <div className="mt-3 flex items-center justify-between border-t border-slate-800/40 pt-3">
          <span className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-slate-500">
            <Scale size={12} strokeWidth={1.75} /> Weight
          </span>
          <div className="flex items-center gap-3">
            <WeightSparkline series={weightSeries} />
            <span className="font-mono text-sm tabular-nums text-slate-200">
              {latestWeight ? `${health.kgToLb(latestWeight.kg).toFixed(1)} lb` : '—'}
            </span>
          </div>
        </div>
      )}
    </section>
  )
}

// ── Today (compact) ─────────────────────────────────────────────────────────

function TodayView({
  consumed,
  balance,
  today,
  goal,
  weight,
}: {
  consumed: number | null
  balance: EnergyBalance | null
  today: DailyEnergy | null
  goal: EnergyGoal
  weight: WeightSample | null
}) {
  void weight
  return (
    <>
      <div className="mt-3 grid grid-cols-3 gap-2">
        <BigStat label="In" value={consumed != null ? Math.round(consumed) : null} unit="kcal" />
        <BigStat
          label="Out"
          value={today && today.active != null && today.basal != null ? today.active + today.basal : null}
          unit="kcal"
        />
        <BigStat
          label="Net"
          value={balance ? balance.net : null}
          unit="kcal"
          signed
          tone={balance ? TONE_TEXT[balance.tone] : undefined}
        />
      </div>
      {balance && (
        <div className="mt-2 flex items-center justify-between">
          <span className={`text-xs font-medium ${TONE_TEXT[balance.tone]}`}>
            {statusLabel(balance, goal)}
          </span>
          <span className="font-mono text-[11px] tabular-nums text-slate-500">
            {Math.round(balance.active)} active + {Math.round(balance.basal)} basal
          </span>
        </div>
      )}
    </>
  )
}

// ── Today + 7d + 30d (Diary) ────────────────────────────────────────────────

function AveragesView({
  consumedToday,
  todayBal,
  today,
  weekly,
  monthly,
  days,
  goal,
  latestWeight,
  expanded,
  onToggle,
}: {
  consumedToday: number | null
  todayBal: EnergyBalance | null
  today: DailyEnergy | null
  weekly: AverageBalance
  monthly: AverageBalance
  days: DailyEnergy[]
  goal: EnergyGoal
  latestWeight: WeightSample | null
  expanded: 7 | 30 | null
  onToggle: (n: 7 | 30) => void
}) {
  return (
    <div className="mt-3">
      <div className="grid grid-cols-3 gap-2">
        <PeriodColumn
          title="Today"
          inVal={consumedToday != null ? Math.round(consumedToday) : null}
          outVal={today && today.active != null && today.basal != null ? today.active + today.basal : null}
          netVal={todayBal ? todayBal.net : null}
          tone={todayBal?.tone}
          footer={latestWeight ? `${health.kgToLb(latestWeight.kg).toFixed(1)} lb` : undefined}
        />
        <PeriodColumn
          title="7-day avg"
          inVal={weekly.avgConsumed}
          outVal={weekly.avgBurned}
          netVal={weekly.avgNet}
          tone={weekly.tone ?? undefined}
          footer={avgFooter(weekly, 7)}
          onTap={() => onToggle(7)}
          active={expanded === 7}
        />
        <PeriodColumn
          title="30-day avg"
          inVal={monthly.avgConsumed}
          outVal={monthly.avgBurned}
          netVal={monthly.avgNet}
          tone={monthly.tone ?? undefined}
          footer={avgFooter(monthly, 30)}
          onTap={() => onToggle(30)}
          active={expanded === 30}
        />
      </div>

      {expanded && (
        <DayBreakdown days={days.slice(-expanded)} goal={goal} />
      )}
    </div>
  )
}

function avgFooter(a: AverageBalance, n: number): string {
  if (a.netDays === 0) return 'Not enough data yet'
  const wd =
    a.weightDeltaKg != null
      ? `${a.weightDeltaKg > 0 ? '+' : ''}${(a.weightDeltaKg * 2.2046226218).toFixed(1)} lb`
      : null
  const coverage = a.netDays < n ? `${a.netDays} of ${n} days` : null
  return [wd, coverage].filter(Boolean).join(' · ')
}

function PeriodColumn({
  title,
  inVal,
  outVal,
  netVal,
  tone,
  footer,
  onTap,
  active,
}: {
  title: string
  inVal: number | null
  outVal: number | null
  netVal: number | null
  tone?: keyof typeof TONE_TEXT
  footer?: string
  onTap?: () => void
  active?: boolean
}) {
  const inner = (
    <>
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wide text-slate-500">{title}</span>
        {onTap && (
          <ChevronDown
            size={12}
            strokeWidth={1.75}
            className={`text-slate-600 transition-transform ${active ? 'rotate-180' : ''}`}
          />
        )}
      </div>
      <dl className="mt-1.5 space-y-0.5 font-mono text-xs tabular-nums">
        <Row k="In" v={inVal != null ? `${inVal}` : '—'} />
        <Row k="Out" v={outVal != null ? `${Math.round(outVal)}` : '—'} />
        <Row
          k="Net"
          v={netVal != null ? `${netVal > 0 ? '+' : ''}${netVal}` : '—'}
          tone={netVal != null && tone ? TONE_TEXT[tone] : undefined}
        />
      </dl>
      {footer && <div className="mt-1 text-[9px] leading-tight text-slate-600">{footer}</div>}
    </>
  )
  const cls = 'rounded-md border border-slate-800/60 bg-slate-950/50 px-2.5 py-2 text-left'
  return onTap ? (
    <button type="button" onClick={onTap} className={`${cls} transition-colors hover:border-slate-700`}>
      {inner}
    </button>
  ) : (
    <div className={cls}>{inner}</div>
  )
}

function Row({ k, v, tone }: { k: string; v: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-1">
      <dt className="text-[10px] text-slate-500">{k}</dt>
      <dd className={tone ?? 'text-slate-200'}>{v}</dd>
    </div>
  )
}

function DayBreakdown({ days, goal }: { days: DailyEnergy[]; goal: EnergyGoal }) {
  const rows = days.slice().reverse() // newest first
  return (
    <ul className="mt-2 max-h-56 space-y-0.5 overflow-y-auto rounded-md border border-slate-800/40 bg-slate-950/40 p-2">
      {rows.map((d) => {
        const b = dailyBalance(d, goal)
        return (
          <li key={d.day} className="flex items-center justify-between font-mono text-[11px] tabular-nums">
            <span className="text-slate-500">{d.day.slice(5)}</span>
            <span className="flex gap-3">
              <span className="text-slate-300">{d.consumed ? Math.round(d.consumed) : '—'}</span>
              <span className="text-slate-500">{b ? Math.round(b.burned) : '—'}</span>
              <span className={b ? TONE_TEXT[b.tone] : 'text-slate-600'}>
                {b ? `${b.net > 0 ? '+' : ''}${b.net}` : '—'}
              </span>
            </span>
          </li>
        )
      })}
      <li className="flex items-center justify-between pt-1 text-[9px] uppercase tracking-wide text-slate-600">
        <span>date</span>
        <span className="flex gap-3">
          <span>in</span>
          <span>out</span>
          <span>net</span>
        </span>
      </li>
    </ul>
  )
}

// ── Shared bits ─────────────────────────────────────────────────────────────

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
  const display = value == null ? '—' : signed ? `${value > 0 ? '+' : ''}${value}` : `${value}`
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
        Connect Apple Health to see calories burned (active + basal) and your net balance.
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
