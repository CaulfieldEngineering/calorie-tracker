import { Activity, RefreshCw, Scale } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useEnergyData } from '../lib/health/useEnergyData'
import { averageBalance, formatGoal, type AverageBalance } from '../lib/health/energy-balance'
import { health, type WeightSample } from '../lib/health'

/**
 * Energy Balance — a clean In / Out / Deficit view for the Diary, plus macros
 * and weight. Driven by `range`:
 *   day   → one calendar day (today, or whichever day `day` names)
 *   week  → 7-day average
 *   month → 30-day average
 *
 * Energy In + macros come from the diary (always work, even on web). Out =
 * basal (BMR computed from the Settings profile — no wearable needed) + active
 * (Apple Health, 0 when disconnected). Deficit = Out − In (positive = ate below
 * burn). Weight comes from Apple Health only. When the profile is incomplete,
 * Out can't be computed and the card prompts to fill it in. Append
 * ?energyDemo=1 to preview on web.
 */

const TONE_TEXT = { emerald: 'text-emerald-400', amber: 'text-amber-400', rose: 'text-rose-400' } as const

type Range = 'day' | 'week' | 'month'
const RANGE_DAYS: Record<Range, number> = { day: 1, week: 7, month: 30 }

/** How far back useEnergyData fetches — and therefore how far back the day
 *  card can render. Older days show no card rather than a row of dashes. */
const WINDOW_DAYS = 30

export function EnergyBalanceCard({
  range,
  day,
  dayLabel,
}: {
  range: Range
  /** Day view only: the local YYYY-MM-DD being viewed. Omit for "today". */
  day?: string
  /** Day view only: how to name that day ("Today" / "Yesterday" / "Jun 12"). */
  dayLabel?: string
}) {
  // Fetch 30d once and slice per tab so tab switches are instant.
  const data = useEnergyData(WINDOW_DAYS)

  const { days, weightSeries, goal } = data
  // Day view picks its day out of the same fetched window, so scrolling back
  // through the Diary costs no extra requests. Week/month keep taking the
  // trailing slice (they're explicitly trailing-window averages).
  const targetDay = range === 'day' && day ? day : null
  const windowSlice = targetDay
    ? days.filter((d) => d.day === targetDay)
    : days.slice(-RANGE_DAYS[range])
  const startDay = windowSlice[0]?.day ?? ''
  const endDay = windowSlice[windowSlice.length - 1]?.day ?? ''
  // Weight readings inside the window, and the latest reading AS OF its end —
  // on a past day that must not be today's weigh-in. For week/month (and for
  // today) endDay is today, so both reduce to the previous behaviour.
  const weightInWindow = weightSeries.filter((w) => {
    const d = w.date.slice(0, 10)
    return d >= startDay && (!endDay || d <= endDay)
  })
  const asOf = endDay ? weightSeries.filter((w) => w.date.slice(0, 10) <= endDay) : weightSeries
  const currentWeight = asOf.length ? asOf[asOf.length - 1] : null
  const summary = averageBalance(windowSlice, weightInWindow.map((w) => w.kg), goal)
  // Whether Apple Health is actually wired up, which is what the "connect
  // Apple Health" nudge below should key off. It used to key off `hasActive`
  // — "this window had no active energy" — which is a DIFFERENT question: a
  // rest day reads as disconnected. `available` starts null while the native
  // check is in flight, so require an explicit true and don't flash the nudge.
  const healthReady = data.available === true && data.connected

  // A day outside the fetched window has no data to show — render nothing
  // rather than a card full of dashes. Still render while loading so the card
  // doesn't pop in on every day change.
  if (targetDay && windowSlice.length === 0 && !data.loading) return null

  return (
    <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex min-w-0 items-center gap-1.5 text-sm font-semibold tracking-tight text-slate-100">
          <Activity size={15} strokeWidth={1.75} className="shrink-0" />
          <span className="truncate">Energy Balance</span>
        </h2>
        <div className="flex shrink-0 items-center gap-2">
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

      <Body
        range={range}
        dayLabel={dayLabel}
        summary={summary}
        currentWeight={currentWeight}
        weightSeries={weightInWindow}
        loading={data.loading}
        healthReady={healthReady}
      />
    </section>
  )
}

function Body({
  range,
  dayLabel,
  summary,
  currentWeight,
  weightSeries,
  loading,
  healthReady,
}: {
  range: Range
  dayLabel?: string
  summary: AverageBalance
  currentWeight: WeightSample | null
  weightSeries: WeightSample[]
  loading: boolean
  /** Apple Health is available AND connected — not "this window had activity". */
  healthReady: boolean
}) {
  const n = RANGE_DAYS[range]
  const isAvg = range !== 'day'
  const outKnown = summary.avgBurned != null
  const deficitKnown = summary.avgNet != null
  // avgNet = In − Out. A deficit (ate below burn) is Out − In = −avgNet, shown
  // positive so "+300" reads as a 300 kcal deficit and "−150" as a surplus.
  const deficit = deficitKnown ? -(summary.avgNet as number) : null

  return (
    <div className="mt-1.5">
      {/* Context line — the day (or "N of 7 days logged") AND the Out
          itemization share one row. Previously two separate lines plus their
          margins; the information is identical, the height is halved. */}
      <p className="text-[10px] leading-tight text-slate-500">
        {contextLabel(range, dayLabel, summary)}
        {summary.avgBasal != null && (
          <>
            <span className="text-slate-700"> · </span>
            <span>Out: </span>
            <span className="font-mono tabular-nums text-slate-400">
              {Math.round(summary.avgBasal)} basal
              {summary.avgActive != null && Math.round(summary.avgActive) > 0
                ? ` + ${Math.round(summary.avgActive)} active`
                : ''}
            </span>
          </>
        )}
        {isAvg && summary.netDays > 0 && summary.netDays < n && (
          <>
            <span className="text-slate-700"> · </span>
            <span>
              deficit from {summary.netDays} of {n}
            </span>
          </>
        )}
      </p>

      {/* In · Out · Deficit — three equal-height boxes (no per-box captions,
          so the row stays even). */}
      <div className="mt-2 grid grid-cols-3 gap-1.5">
        <Metric label={isAvg ? 'In / day' : 'In'} value={summary.avgConsumed} unit="kcal" />
        <Metric label={isAvg ? 'Out / day' : 'Out'} value={summary.avgBurned} unit="kcal" />
        <Metric
          label="Deficit"
          value={deficit}
          unit="kcal"
          signed
          tone={summary.tone ? toneText(summary.tone) : undefined}
        />
      </div>

      {/* Macros and weight share one row — they're both single short values and
          were each costing a full block (the weight row had its own divider and
          vertical padding). Weight is Apple-Health-only, so the right half
          simply stays empty off-device and macros keep the row. */}
      {(summary.avgProtein != null || currentWeight) && (
        <div className="mt-2 flex items-center justify-between gap-3">
          {summary.avgProtein != null ? (
            <p className="min-w-0 truncate text-[11px] text-slate-400">
              <span className="text-slate-500">{isAvg ? 'Avg macros ' : 'Macros '}</span>
              <span className="font-mono tabular-nums text-slate-200">
                {Math.round(summary.avgProtein)}P · {Math.round(summary.avgCarbs ?? 0)}C ·{' '}
                {Math.round(summary.avgFat ?? 0)}F
              </span>
            </p>
          ) : (
            <span />
          )}
          {currentWeight && (
            <div className="flex shrink-0 items-center gap-2">
              <Scale size={11} strokeWidth={1.75} className="text-slate-500" />
              {weightSeries.length >= 2 && <WeightSparkline series={weightSeries} />}
              <span className="font-mono text-[11px] tabular-nums text-slate-200">
                {health.kgToLb(currentWeight.kg).toFixed(1)} lb
              </span>
              {isAvg && summary.weightDeltaKg != null && (
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    summary.weightDeltaKg < 0
                      ? 'text-emerald-400'
                      : summary.weightDeltaKg > 0
                        ? 'text-amber-400'
                        : 'text-slate-500'
                  }`}
                >
                  {fmtSigned(Math.round(summary.weightDeltaKg * 2.2046226218 * 10) / 10)} lb
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Profile incomplete → Out can't be computed. Point to Settings instead
          of the old dead "Connect Apple Health" button (Out no longer needs AH). */}
      {summary.avgBurned == null && !loading && (
        <div className="mt-2 rounded-md border border-dashed border-slate-800 px-3 py-2 text-center">
          <p className="text-[11px] leading-snug text-slate-500">
            Add your height, birth date, sex and weight in Settings to calculate calories burned.
          </p>
          <Link
            to="/settings"
            className="mt-1.5 inline-block rounded-md bg-slate-100 px-3 py-1 text-xs font-medium text-slate-900 hover:bg-white"
          >
            Complete your profile
          </Link>
        </div>
      )}

      {/* Apple Health is optional — it only adds active energy + weight. Shown
          only when Health genuinely ISN'T connected (Dispatch's 07-15 TRIAGE
          #3): keying this off `hasActive` meant any zero-activity window got
          told to connect Health it already had connected — every rest day, and
          far more visible now the card renders on past days too. When Health IS
          connected a quiet day needs no caption; the Out breakdown above
          already reads "N basal" with no active term. Kept to one line. */}
      {outKnown && !healthReady && (
        <p className="mt-2 text-[10px] leading-tight text-slate-600">
          Out is basal only — connect Apple Health in Settings for active calories and weight.
        </p>
      )}
    </div>
  )
}

/** Left half of the context line: which day, or how much of the window logged. */
function contextLabel(range: Range, dayLabel: string | undefined, s: AverageBalance): string {
  if (range === 'day') return dayLabel ?? 'Today'
  return `${s.loggedDays} of ${RANGE_DAYS[range]} days logged`
}

// ── Shared bits ──────────────────────────────────────────────────────────────

function toneText(tone: AverageBalance['tone']): string {
  return tone ? TONE_TEXT[tone] : 'text-slate-100'
}

function fmtSigned(v: number): string {
  return `${v > 0 ? '+' : ''}${v}`
}

function Metric({
  label,
  value,
  unit,
  sub,
  signed,
  tone,
}: {
  label: string
  value: number | null
  unit: string
  sub?: string
  signed?: boolean
  tone?: string
}) {
  const display = value == null ? '—' : signed ? fmtSigned(Math.round(value)) : `${Math.round(value)}`
  return (
    <div className="rounded-md border border-slate-800/60 bg-slate-950/50 px-2 py-1.5">
      <div className="text-[10px] uppercase leading-tight tracking-wide text-slate-500">{label}</div>
      <div
        className={`font-mono text-base font-semibold leading-tight tabular-nums ${value != null && tone ? tone : 'text-slate-100'}`}
      >
        {display}
        <span className="ml-1 text-[10px] font-normal text-slate-600">{unit}</span>
      </div>
      {sub && <div className="text-[10px] leading-tight text-slate-600">{sub}</div>}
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
