/** The Diary tab: one day with its totals, energy, activity and meals; and the days before it. */
import { useRef, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Image as ImageIcon, Plus, Share } from 'lucide-react'
import { deleteEntry } from '../lib/api'
import { dayOf, totals } from '../lib/diary'
import { captureDiaryAsPng, downloadBlobAsFile, shareBlobAsFile } from '../lib/export-diary-image'
import { averageBalance, formatGoal } from '../lib/health/energy-balance'
import { health } from '../lib/health'
import { useEnergyData } from '../lib/health/useEnergyData'
import { useWorkouts } from '../lib/health/useWorkouts'
import { useEntries, useOutbox, useSettings, useUp } from '../lib/hooks'
import { localDate, shiftDateString } from '../lib/time'
import { deriveEntryTitle, type FoodEntry, type MealType, type NocoAttachmentMeta } from '../lib/types'
import { Bar, Group, Head, n0, pop, push, Row, Screen, Swipe, Switch } from '../ui'
import { clock, EntryForm, EntryScreen, list, MEALS } from './Entry'
import { ProfileScreen, WeightScreen } from './Settings'
import { Water } from './Water'

const noon = (day: string) => new Date(`${day}T12:00:00`)
function nameOf(day: string): string {
  const today = localDate()
  if (day === today) return 'Today'
  if (day === shiftDateString(today, -1)) return 'Yesterday'
  return noon(day).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) })
}
const mealOf = (e: FoodEntry): MealType => (MEALS.includes(e.Meal) ? e.Meal : 'Snack')
const signed = (v: number) => `${v > 0 ? '+' : ''}${(Math.round(v * 10) / 10 || 0).toFixed(1)}`

export function DiaryTab() {
  // Null is today, so a phone left open over midnight moves on with the day.
  const [picked, setPicked] = useState<string | null>(null)
  const day = picked ?? localDate()
  const setDay = (d: string) => setPicked(d === localDate() ? null : d)
  const entries = useEntries(day, day)
  const waiting = new Set(useOutbox().map((i) => i.id))
  const up = useUp()
  const s = useSettings()
  const shot = useRef<HTMLDivElement>(null)
  const t = totals(entries)
  async function share() {
    const blob = await captureDiaryAsPng(shot.current!, { rangeLabel: nameOf(day) })
    const file = `diary-${day}.png`
    if (!(await shareBlobAsFile(blob, file))) downloadBlobAsFile(blob, file)
  }
  return (
    <div className="screen">
      <Bar left={<button className="icon" aria-label="Days" onClick={() => push(<DaysScreen open={setDay} />)}><CalendarDays size={22} strokeWidth={1.75} /></button>}
        title={<div style={{ display: 'flex', alignItems: 'center' }}>
          <button className="icon" aria-label="Day before" onClick={() => setDay(shiftDateString(day, -1))}><ChevronLeft size={22} strokeWidth={1.75} /></button>
          <label style={{ position: 'relative', minWidth: 108, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <h1>{nameOf(day)}</h1>
            <input type="date" aria-label="Pick a day" value={day} max={localDate()} onChange={(e) => e.target.value && setDay(e.target.value)} style={{ position: 'absolute', inset: 0, opacity: 0, width: '100%', height: '100%' }} />
          </label>
          <button className="icon" aria-label="Day after" disabled={day >= localDate()} onClick={() => setDay(shiftDateString(day, 1))}><ChevronRight size={22} strokeWidth={1.75} /></button>
        </div>}
        right={<button className="icon" aria-label="Share" onClick={() => void share().catch(() => alert('The picture could not be made.'))}><Share size={21} strokeWidth={1.75} /></button>} />
      <div className="scroll"><div className="wide" ref={shot}>
        {!up && <p className="foot" style={{ marginBottom: 12 }}>Offline</p>}
        <div className="sum"><span><b data-testid="day-total">{n0(t.kcal)}</b> <span className="foot">kcal</span></span>
          {s.dailyKcal !== null && <span className={`foot ${t.kcal > s.dailyKcal ? 'bad' : ''}`}>{t.kcal > s.dailyKcal ? `${n0(t.kcal - s.dailyKcal)} over ${n0(s.dailyKcal)}` : `${n0(s.dailyKcal - t.kcal)} left of ${n0(s.dailyKcal)}`}</span>}
        </div>
        <div className="macros">
          <div><span>Protein</span>{n0(t.p)} g{s.dailyProteinG !== null && <em className="foot" style={{ display: 'inline', fontStyle: 'normal' }}> of {n0(s.dailyProteinG)}</em>}</div>
          <div><span>Carbs</span>{n0(t.c)} g</div><div><span>Fat</span>{n0(t.f)} g</div>
        </div>
        <Water day={day} />
        <Energy day={day} />
        {day === localDate() && <Activity />}
        {MEALS.map((m) => {
          const items = entries.filter((e) => mealOf(e) === m)
          return <section key={m}>
            <div className="head" style={{ marginTop: 12, minHeight: 44 }}><h2>{m}{items.length > 0 && <span style={{ fontWeight: 400 }}>{`  ${n0(totals(items).kcal)}`}</span>}</h2>
              <button className="icon" data-export-exclude aria-label={`Add to ${m}`} style={{ marginRight: -12, color: 'var(--accent-ink)' }} onClick={() => push(<EntryForm meal={m} day={day} />)}><Plus size={20} strokeWidth={1.75} /></button></div>
            {items.length > 0 && <Group>{items.map((e) => <Swipe key={e.Id} onDelete={() => { if (confirm(`Delete ${deriveEntryTitle(e)}?`)) void deleteEntry(e.Id!) }}>
              <button className="row" onClick={() => push(<EntryScreen id={e.Id!} seen={e} />)}>
                <span className="two"><span>{deriveEntryTitle(e)}</span><span className="foot">{clock(e.DateTime)}{waiting.has(e.Id) ? ' · Waiting to send' : ''}</span></span>
                {list<NocoAttachmentMeta>(e.Photos as NocoAttachmentMeta[]).length > 0 && <ImageIcon size={18} strokeWidth={1.75} aria-label="Has a photo" />}
                <span className="val strong">{n0(e.Calories ?? 0)}</span>
              </button></Swipe>)}</Group>}
          </section>
        })}
      </div></div>
    </div>
  )
}

function Energy({ day }: { day: string }) {
  const d = useEnergyData(30)
  const one = d.days.find((x) => x.day === day)
  if (d.loading || !one) return null
  const kg = d.weightSeries.filter((w) => localDate(new Date(w.date)) === day).at(-1)?.kg
  const weight = kg !== undefined && <Row name="Weight" value={`${health.kgToLb(kg).toFixed(1)} lb`} tone="strong" onClick={() => push(<WeightScreen />)} />
  const b = averageBalance([one], [], d.goal)
  if (b.avgBurned === null) return <><Head title="Energy" /><Group><Row name="Calories burned" value="Not set up" onClick={() => push(<ProfileScreen />)} />{weight}</Group></>
  const open = () => push(<BurnedScreen basal={b.avgBasal ?? 0} active={b.avgActive ?? 0} />)
  return <><Head title="Energy" /><Group>
    <Row name="Calories burned" value={n0(b.avgBurned)} tone="strong" onClick={open} />
    {b.avgNet !== null && <Row name={b.avgNet > 0 ? 'Surplus' : 'Deficit'} value={n0(Math.abs(b.avgNet))} tone="strong" />}
    {weight}
  </Group></>
}
const BurnedScreen = ({ basal, active }: { basal: number; active: number }) => <Screen title="Calories burned"><Group><Row name="At rest" value={n0(basal)} tone="strong" /><Row name="Active" value={n0(active)} tone="strong" /><Row name="Total" value={n0(basal + active)} tone="strong" /></Group></Screen>

function Activity() {
  const w = useWorkouts()
  if (!w.hasData) return null
  return <><Head title="Activity"><span>{n0(w.contributing)} kcal</span></Head><Group>
    {w.clusters.map((c) => <button key={c.key} className="row" onClick={() => push(<WorkoutScreen id={c.key} />)}>
      <span className="two"><span className={c.userIgnored ? 'struck' : ''}>{c.primary.activityName}</span><span className="foot">{clock(c.primary.startAt)} · {n0(c.primary.durationMin)} min{c.duplicates.length ? ` · ${c.members.length} sources` : ''}</span></span>
      <span className={`val strong ${c.userIgnored ? 'struck' : ''}`}>{n0(c.primary.activeKcal)}</span><ChevronRight size={18} strokeWidth={1.75} /></button>)}
    {w.ambient > 0 && <Row name="Other movement" value={n0(w.ambient)} tone="strong" />}
  </Group></>
}
function WorkoutScreen({ id }: { id: string }) {
  const w = useWorkouts()
  const c = w.clusters.find((x) => x.key === id)
  if (!c) return <Screen title="Workout">{null}</Screen>
  return <Screen title={c.primary.activityName}>
    <Group><Row name="Start" value={clock(c.primary.startAt)} tone="strong" /><Row name="Length" value={`${n0(c.primary.durationMin)} min`} tone="strong" /><Row name="Calories" value={n0(c.primary.activeKcal)} tone="strong" />
      <Switch name="Count this workout" on={!c.userIgnored} onChange={(v) => (v ? w.restore(c.primary.id) : w.ignore(c.primary.id))} /></Group>
    {c.duplicates.length > 0 && !c.userIgnored && <><Head title="Counted from" /><Group>{c.members.map((m) => <button key={m.id} className="row" aria-pressed={m.id === c.primary.id} onClick={() => w.setPrimary(c.key, m.id)}><span className="name">{m.sourceApp ?? 'Unknown'}</span><span className="val">{n0(m.activeKcal)}</span><span className="good" style={{ width: 16 }}>{m.id === c.primary.id ? '✓' : ''}</span></button>)}</Group>
      <button className="btn" onClick={() => { w.unmerge(c.key); pop() }}>Count separately</button></>}
  </Screen>
}

/** The last 30 days, with what a week and a month average to. */
function DaysScreen({ open }: { open: (day: string) => void }) {
  const today = localDate(), from = shiftDateString(today, -29)
  const entries = useEntries(from, today)
  const d = useEnergyData(30)
  const s = useSettings()
  const days = Array.from({ length: 30 }, (_, i) => shiftDateString(today, -i))
  const avg = (n: number) => {
    const span = d.days.slice(-n), first = span[0]?.day ?? today
    const weights = d.weightSeries.filter((w) => localDate(new Date(w.date)) >= first)
    const b = averageBalance(span, weights.map((w) => w.kg), d.goal)
    return <><Head title={`Last ${n} days`}><span>{b.loggedDays} logged</span></Head><Group>
      <Row name="Eaten a day" value={b.avgConsumed === null ? 'None' : n0(b.avgConsumed)} tone="strong" />
      {b.avgBurned !== null && <Row name="Burned a day" value={n0(b.avgBurned)} tone="strong" />}
      {b.avgNet !== null && <Row name={b.avgNet > 0 ? 'Surplus a day' : 'Deficit a day'} value={n0(Math.abs(b.avgNet))} tone="strong" />}
      {b.avgProtein !== null && <Row name="Protein, carbs, fat" value={`${n0(b.avgProtein)}, ${n0(b.avgCarbs ?? 0)}, ${n0(b.avgFat ?? 0)} g`} tone="strong" />}
      {b.weightDeltaKg !== null && <Row name="Weight change" value={`${signed(health.kgToLb(b.weightDeltaKg))} lb`} tone="strong" />}
    </Group></>
  }
  return <Screen title="Days">
    {!d.loading && <>{avg(7)}{avg(30)}</>}
    {!d.loading && s.energyGoalType !== 'maintenance' && s.energyGoalKcal !== null && <><Head title="Goal" /><Group><Row name="Energy goal" value={formatGoal(d.goal)} /></Group></>}
    <Head title="Each day" />
    <Group>{days.map((day) => {
      const l = entries.filter((e) => dayOf(e) === day), t = totals(l)
      return <button key={day} className="row" onClick={() => { open(day); pop() }}><span className="two"><span>{nameOf(day)}</span>{l.length > 0 && <span className="foot">Protein {n0(t.p)}, carbs {n0(t.c)}, fat {n0(t.f)} g</span>}</span>
        <span className={`val ${!l.length ? '' : s.dailyKcal !== null && t.kcal > s.dailyKcal ? 'bad' : 'strong'}`}>{l.length ? n0(t.kcal) : 'None'}</span><ChevronRight size={18} strokeWidth={1.75} /></button>
    })}</Group>
  </Screen>
}
