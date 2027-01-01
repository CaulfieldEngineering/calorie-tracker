/** The Settings tab: targets, profile, Apple Health, weight, reminders, looks, and anything that could not be sent. */
import { useCallback, useEffect, useState } from 'react'
import { App as CapApp } from '@capacitor/app'
import { addWeight, deleteWeight, listWeights, weighedAt, type WeightRow } from '../lib/api'
import { exportAllData } from '../lib/export-data'
import { health, SCOPE_VERSION } from '../lib/health'
import { getAckedScopeVersion, getHealthLastSync, isHealthConnected, isHealthNativePlatform, runScopeMigration, setAckedScopeVersion, setHealthConnected, setHealthLastSync } from '../lib/health/connection'
import type { EnergyGoalType } from '../lib/health/energy-balance'
import { getDirtyDays, isAutoSyncEnabled, resetDayLedger, setAutoSyncEnabled } from '../lib/health/nutrition-sync'
import { backfillHistory, HEALTH_SYNC_EVENT, resetSyncEngineState, syncNow, type SyncSummary } from '../lib/health/sync-engine'
import { resyncWater } from '../lib/health/water-sync'
import { useFresh, useOutbox, useSettings } from '../lib/hooks'
import { drop, retry } from '../lib/outbox'
import { ensureNotificationPermission, isNativeReminderPlatform, syncReminders } from '../lib/reminders'
import { saveSettings, type MealReminder, type Sex, type UserSettings } from '../lib/settings'
import { localDate, shiftDateString } from '../lib/time'
import { weightTrend } from '../lib/weight-trend'
import { Bar, Choice, Field, Group, Head, kept, num, pop, push, Row, Screen, Swipe, Switch } from '../ui'

const save = (p: Partial<UserSettings>) => saveSettings(p)
const GOALS = [['maintenance', 'Maintain'], ['deficit', 'Deficit'], ['surplus', 'Surplus'], ['custom', 'Custom']] as const
const SEXES = [['male', 'Male'], ['female', 'Female']] as const
const when = (ms: number) => new Date(ms).toLocaleString('en-US', { ...(localDate(new Date(ms)) === localDate() ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' })
const clock12 = (t: string) => new Date(`2000-01-01T${t}`).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

export function SettingsTab() {
  const s = useSettings()
  const out = useOutbox()
  const [version, setVersion] = useState('')
  useEffect(() => { if (isHealthNativePlatform()) void CapApp.getInfo().then((i) => setVersion(i.version)).catch(() => {}) }, [])
  const on = s.reminders.filter((r) => r.enabled).length
  return (
    <div className="screen"><Bar title="Settings" /><div className="scroll"><div className="wide">
      {out.length > 0 && <><Head title="Not sent yet" /><Group><Row name="Changes" value={out.length} onClick={() => push(<WaitingScreen />)} /></Group></>}
      <Head title="Targets" />
      <Group>
        <Row name="Calories a day" value={s.dailyKcal ?? 'Not set'} onClick={() => push(<NumberScreen title="Calories a day" unit="kcal" lo={500} hi={10000} value={s.dailyKcal} onSave={(v) => save({ dailyKcal: v })} />)} />
        <Row name="Protein a day" value={s.dailyProteinG === null ? 'Not set' : `${s.dailyProteinG} g`} onClick={() => push(<NumberScreen title="Protein a day" unit="g" lo={1} hi={600} value={s.dailyProteinG} onSave={(v) => save({ dailyProteinG: v })} />)} />
      </Group>
      <Head title="Body" />
      <Group><Row name="Profile" onClick={() => push(<ProfileScreen />)} /><Row name="Weight" onClick={() => push(<WeightScreen />)} />
        {isHealthNativePlatform() && <Row name="Apple Health" value={isHealthConnected() ? 'Connected' : 'Off'} onClick={() => push(<HealthScreen />)} />}</Group>
      <Head title="App" />
      <Group>
        <Switch name="Dark" on={s.dark} onChange={(v) => save({ dark: v })} />
        {isNativeReminderPlatform() && <Switch name="Save photos to album" on={s.savePhotosToAlbum} onChange={(v) => save({ savePhotosToAlbum: v })} />}
        {isNativeReminderPlatform() && <Row name="Reminders" value={on || 'None'} onClick={() => push(<RemindersScreen />)} />}
        <Row name="Export data" onClick={() => void exportAllData().catch(() => alert('There is nothing to export.'))} />
        {version && <Row name="Version" value={version} />}
      </Group>
    </div></div></div>
  )
}

function NumberScreen({ title, unit, lo, hi, value, onSave }: { title: string; unit: string; lo: number; hi: number; value: number | null; onSave: (v: number | null) => void }) {
  const [t, setT] = useState(value === null ? '' : String(value))
  const v = num(t), ok = v === null || (v >= lo && v <= hi)
  return <Screen title={title} left={<button className="text" onClick={() => pop()}>Cancel</button>} right={<button className="text" disabled={!ok} onClick={() => { onSave(v === null ? null : Math.round(v)); pop() }}>Save</button>}>
    <Group><Field name={title} unit={unit} inputMode="numeric" autoFocus value={t} placeholder="Not set" onChange={(e) => setT(e.target.value)} /></Group></Screen>
}

export function ProfileScreen() {
  const s = useSettings()
  const inches = s.heightCm === null ? null : Math.round(s.heightCm / 2.54)
  const [ft, setFt] = useState(inches === null ? '' : String(Math.floor(inches / 12)))
  const [inch, setInch] = useState(inches === null ? '' : String(inches % 12))
  const [lb, setLb] = useState(s.weightLb === null ? '' : String(s.weightLb))
  const height = (f: string, i: string) => { const a = num(f), b = num(i) ?? 0; if (a && a >= 3 && a <= 8 && b >= 0 && b < 12) save({ heightCm: Math.round((a * 12 + b) * 2.54 * 10) / 10 }) }
  return <Screen title="Profile">
    <Group>
      <Row name="Sex" value={SEXES.find(([v]) => v === s.sex)?.[1] ?? 'Not set'} onClick={() => push(<Choice title="Sex" value={(s.sex ?? '') as Sex} options={SEXES} onChange={(v) => save({ sex: v })} />)} />
      <Field name="Birth date" type="date" value={s.birthDate ?? ''} onChange={(e) => e.target.value && save({ birthDate: e.target.value })} />
      <Field name="Height, feet" unit="ft" inputMode="numeric" value={ft} onChange={(e) => { setFt(e.target.value); height(e.target.value, inch) }} />
      <Field name="Height, inches" unit="in" inputMode="numeric" value={inch} onChange={(e) => { setInch(e.target.value); height(ft, e.target.value) }} />
      <Field name="Weight" unit="lb" inputMode="decimal" value={lb} onChange={(e) => { setLb(e.target.value); const v = num(e.target.value); if (v && v >= 40 && v <= 900) save({ weightLb: v }) }} />
    </Group>
    <Head title="Energy goal" />
    <Group>
      <Row name="Goal" value={GOALS.find(([v]) => v === s.energyGoalType)?.[1]} onClick={() => push(<Choice<EnergyGoalType> title="Goal" value={s.energyGoalType} options={GOALS} onChange={(v) => save({ energyGoalType: v })} />)} />
      {s.energyGoalType !== 'maintenance' && <Row name="Calories a day" value={s.energyGoalKcal ?? 'Not set'} onClick={() => push(<NumberScreen title="Calories a day" unit="kcal" lo={s.energyGoalType === 'custom' ? -5000 : 0} hi={5000} value={s.energyGoalKcal} onSave={(v) => save({ energyGoalKcal: v })} />)} />}
    </Group>
  </Screen>
}

export function WeightScreen() {
  const [rows, setRows] = useState<WeightRow[] | null>(null)
  const [lbs, setLbs] = useState(''), [day, setDay] = useState(localDate())
  const out = useOutbox()
  const load = useCallback(() => { listWeights().then(setRows).catch(() => setRows((r) => r ?? [])) }, [])
  useFresh(load)
  const mark = out.filter((i) => i.kind.startsWith('weight')).map((i) => i.key).join()
  useEffect(load, [load, mark])
  const v = num(lbs), ok = v !== null && v >= 40 && v <= 900 && !!day
  const from = shiftDateString(localDate(), -90)
  const pts = weightTrend((rows ?? []).map((r) => ({ day: localDate(weighedAt(r)), lbs: r.lbs })).filter((r) => r.day >= from))
  const lo = Math.min(...pts.map((p) => p.lbs)), hi = Math.max(...pts.map((p) => p.lbs)), t0 = Date.parse(pts[0]?.day ?? from), span = Date.parse(pts.at(-1)?.day ?? from) - t0 || 1
  const x = (d: string) => 4 + ((Date.parse(d) - t0) / span) * 292, y = (v: number) => 76 - ((v - lo) / (hi - lo || 1)) * 72
  return <Screen title="Weight">
    <Group><Field name="Day" type="date" value={day} max={localDate()} onChange={(e) => setDay(e.target.value)} /><Field name="Weight" unit="lb" inputMode="decimal" value={lbs} placeholder="0.0" onChange={(e) => setLbs(e.target.value)} /></Group>
    <button className="btn main" style={{ marginTop: 12 }} disabled={!ok} onClick={async () => { if (await kept(() => addWeight(day, v!))) setLbs('') }}>Add</button>
    {pts.length > 1 && <><Head title="Trend"><span>{pts.at(-1)!.trend.toFixed(1)} lb</span></Head>
      <svg viewBox="0 0 300 80" width="100%" role="img" aria-label="Weight over time" style={{ display: 'block' }}>{pts.map((p) => <circle key={p.day} cx={x(p.day)} cy={y(p.lbs)} r="1.5" fill="var(--line-strong)" />)}<polyline fill="none" stroke="var(--accent-ink)" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" points={pts.map((p) => `${x(p.day)},${y(p.trend)}`).join(' ')} /></svg></>}
    {rows && rows.length > 0 && <><Head title="Readings" /><Group>{rows.slice(0, 60).map((r) => <Swipe key={r.Id} onDelete={() => { if (confirm('Delete this reading?')) void kept(() => deleteWeight(r.Id)) }}><Row name={weighedAt(r).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} value={`${r.lbs.toFixed(1)} lb`} tone="strong" /></Swipe>)}</Group></>}
  </Screen>
}

function HealthScreen() {
  const [connected, setConnected] = useState(isHealthConnected)
  const [auto, setAuto] = useState(isAutoSyncEnabled)
  const [last, setLast] = useState(getHealthLastSync)
  const [busy, setBusy] = useState(false)
  const [denied, setDenied] = useState(false)
  const [note, setNote] = useState('')
  const [left, setLeft] = useState(() => getDirtyDays().length)
  const check = useCallback(async () => { const w = await health.getWriteStatus(); setDenied(Object.values(w).some((v) => v === 'denied')) }, [])
  useEffect(() => {
    if (isHealthConnected()) void check().then(() => runScopeMigration({ stored: getAckedScopeVersion(), current: SCOPE_VERSION, native: true, available: true, connected: true, requestAuthorization: () => health.requestAuthorization(), persist: setAckedScopeVersion })).catch(() => {})
    const seen = (e: Event) => { const s = (e as CustomEvent<SyncSummary>).detail; if (s.running) return; setLeft(getDirtyDays().length); if (s.ok && !s.skipped) { setHealthLastSync(s.at); setLast(s.at) } }
    window.addEventListener(HEALTH_SYNC_EVENT, seen)
    return () => window.removeEventListener(HEALTH_SYNC_EVENT, seen)
  }, [check])
  async function run(fn: () => Promise<SyncSummary>) {
    setBusy(true); setNote('')
    void resyncWater()
    try {
      const s = await fn()
      setNote(s.skipped === 'write-denied' ? 'Not allowed in the Health app' : s.ok ? 'Up to date' : 'Not finished')
    } catch { setNote('Not finished') } finally { setBusy(false); setLeft(getDirtyDays().length) }
  }
  async function connect() {
    setBusy(true); setNote('')
    try {
      const { granted } = await health.requestAuthorization()
      if (!granted) { setNote('Not allowed in the Health app'); return }
      setHealthConnected(true); setConnected(true); setAckedScopeVersion(SCOPE_VERSION)
      await check()
      if (!isAutoSyncEnabled()) void resyncWater()
      if (isAutoSyncEnabled()) await run(syncNow)
    } catch { setNote('Apple Health did not answer') } finally { setBusy(false) }
  }
  function off() {
    if (!confirm('Disconnect Apple Health?')) return
    setHealthConnected(false); setConnected(false); resetDayLedger(); resetSyncEngineState(); setNote('')
  }
  if (!connected) return <Screen title="Apple Health"><Group><Row name="Writes" value="Calories, protein, carbs, fat, water" /><Row name="Reads" value="Weight, activity, water" />{note && <Row name="Status" value={note} tone="bad" />}</Group><button className="btn main" disabled={busy} onClick={() => void connect()}>Connect</button></Screen>
  return <Screen title="Apple Health">
    <Group>
      <Switch name="Write meals" on={auto} onChange={(v) => { setAuto(v); setAutoSyncEnabled(v); if (v) void run(syncNow) }} />
      <Row name="Last written" value={last ? when(last) : 'Never'} />
      {left > 0 && <Row name="Days waiting" value={left} />}
      {(busy || note || denied) && <Row name="Status" value={busy ? 'Working' : note || 'Not allowed in the Health app'} tone={!busy && denied ? 'bad' : undefined} />}
    </Group>
    <button className="btn" disabled={busy} onClick={() => void run(syncNow)}>Write now</button>
    <button className="btn" disabled={busy} onClick={() => void run(backfillHistory)}>Write all history</button>
    <button className="btn warn" disabled={busy} onClick={off}>Disconnect</button>
  </Screen>
}

function RemindersScreen() {
  const s = useSettings()
  const set = async (reminders: MealReminder[]) => {
    if (reminders.some((r) => r.enabled) && !(await ensureNotificationPermission())) alert('Notifications are off for this app in the Settings app.')
    save({ reminders }); void syncReminders(reminders)
  }
  return <Screen title="Reminders" right={s.reminders.length < 6 ? <button className="text" onClick={() => push(<ReminderForm onSave={(r) => void set([...s.reminders, r])} />)}>Add</button> : undefined}>
    {s.reminders.length ? <Group>{s.reminders.map((r) => <Swipe key={r.id} onDelete={() => void set(s.reminders.filter((x) => x.id !== r.id))}><Switch name={`${clock12(r.time)}, ${r.label}`} on={r.enabled} onChange={(v) => void set(s.reminders.map((x) => (x.id === r.id ? { ...x, enabled: v } : x)))} /></Swipe>)}</Group> : <p className="empty">No reminders</p>}
  </Screen>
}
function ReminderForm({ onSave }: { onSave: (r: MealReminder) => void }) {
  const [time, setTime] = useState('12:00'), [label, setLabel] = useState('Log lunch')
  return <Screen title="New reminder" left={<button className="text" onClick={() => pop()}>Cancel</button>} right={<button className="text" disabled={!time || !label.trim()} onClick={() => { onSave({ id: String(Date.now()), time, label: label.trim(), enabled: true }); pop() }}>Add</button>}>
    <Group><Field name="Time" type="time" value={time} onChange={(e) => setTime(e.target.value)} /><Field name="Words" value={label} onChange={(e) => setLabel(e.target.value)} /></Group></Screen>
}

/** What has not reached the server: waiting, or refused and kept until something is done about it. */
function WaitingScreen() {
  const out = useOutbox()
  return <Screen title="Not sent yet">{out.length ? out.map((i) => <div key={i.key} style={{ marginBottom: 16 }}><Group>
    <div className="row"><span className="two"><span>{i.label}</span><span className="foot">{when(i.at)} · {i.error ? 'Refused' : 'Waiting'}</span></span>{i.error && <button className="text" onClick={() => void retry(i.key)}>Retry</button>}<button className="text bad" onClick={() => { if (confirm(`Remove ${i.label}? It will not be saved.`)) void drop(i.key) }}>Remove</button></div></Group></div>) : <p className="empty">Everything is sent</p>}</Screen>
}
