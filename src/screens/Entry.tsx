/** One diary entry: to read, to change, to delete, to log again, to keep as a meal. Also the form for a new one. */
import { useEffect, useRef, useState } from 'react'
import { ImageLightbox } from '../components/ImageLightbox'
import { Markdown } from '../components/Markdown'
import { createEntry, createFood, deleteEntry, updateEntry, type EntryFields } from '../lib/api'
import { useEntries, useOutbox } from '../lib/hooks'
import { fileUrl } from '../lib/net'
import { realId } from '../lib/outbox'
import { deriveEntryTitle, type Citation, type FoodEntry, type MealType, type NocoAttachmentMeta } from '../lib/types'
import { Field, go, Group, Head, kept, n0, num, Pick, pop, push, Row, Screen } from '../ui'

export const MEALS: readonly MealType[] = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Drink']
export const mealNow = (d = new Date()): MealType => { const h = d.getHours() + d.getMinutes() / 60; return h >= 4 && h < 10.5 ? 'Breakfast' : h >= 10.5 && h < 14 ? 'Lunch' : h >= 17 && h < 21 ? 'Dinner' : 'Snack' }
export const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
export const list = <T,>(v: T[] | string | null | undefined): T[] => { if (Array.isArray(v)) return v; try { const j = JSON.parse(v ?? '[]') as unknown; return Array.isArray(j) ? (j as T[]) : [] } catch { return [] } }
const toInput = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) }
export const toStore = (local: string) => `${new Date(local).toISOString().slice(0, 19)}+00:00`

/** Notes without the marks around bold words. */
const plain = (s?: string | null) => (s ?? '').replace(/\*\*/g, '').trim()

export function Photos({ items, size }: { items: NocoAttachmentMeta[] | string | null | undefined; size?: number }) {
  const [open, setOpen] = useState<string | null>(null)
  const urls = list<NocoAttachmentMeta>(items).map((p) => fileUrl(p.signedUrl ?? p.url)).filter((u): u is string => !!u)
  if (!urls.length) return null
  return <><div className="pics">{urls.map((u) => <button key={u} style={size ? { width: size, height: size } : undefined} aria-label="Open photo" onClick={() => setOpen(u)}><img src={u} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} /></button>)}</div>{open && <ImageLightbox src={open} onClose={() => setOpen(null)} />}</>
}

export function EntryScreen({ id, seen }: { id: number; seen: FoodEntry }) {
  const live = useEntries('0000-00-00', '9999-99-99').find((e) => e.Id === realId(id))
  const item = useOutbox().find((i) => i.id === id && i.kind === 'entry-new')
  const e = live ?? seen
  const title = deriveEntryTitle(e)
  const fields = (): EntryFields => ({ Title: title, Description: e.Description, Meal: mealNow(), DateTime: toStore(toInput(new Date().toISOString())), Calories: e.Calories, Protein_g: e.Protein_g, Carbs_g: e.Carbs_g, Fat_g: e.Fat_g, AI_Confidence: e.AI_Confidence })
  const sources = list<Citation>(e.Citations as Citation[] | string | null).filter((c) => c.url)
  const notes = plain(e.Description)
  return (
    <Screen title="Entry" right={live ? <button className="text" onClick={() => push(<EntryForm entry={e} />)}>Edit</button> : undefined}>
      <Group>
        <div className="row stack"><span>{title}</span></div>
        <Row name="Meal" value={e.Meal} tone="strong" />
        <Row name="Time" value={new Date(e.DateTime).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} tone="strong" />
        {item && <Row name="Status" value={item.error ? 'Not sent' : 'Waiting to send'} />}
      </Group>
      <Head title="Nutrition" />
      <Group>
        <Row name="Calories" value={n0(e.Calories ?? 0)} tone="strong" />
        <Row name="Protein" value={`${n0(e.Protein_g ?? 0)} g`} tone="strong" />
        <Row name="Carbs" value={`${n0(e.Carbs_g ?? 0)} g`} tone="strong" />
        <Row name="Fat" value={`${n0(e.Fat_g ?? 0)} g`} tone="strong" />
        {e.AI_Confidence && <Row name="Confidence" value={e.AI_Confidence[0].toUpperCase() + e.AI_Confidence.slice(1)} />}
      </Group>
      {list(e.Photos as NocoAttachmentMeta[]).length > 0 && <><Head title="Photos" /><Photos items={e.Photos} /></>}
      {notes && notes !== title && <><Head title="Notes" /><div className="said"><Markdown text={notes} /></div></>}
      {sources.length > 0 && <><Head title="Sources" /><Group>{sources.map((c, i) => <a key={i} className="row" href={c.url} target="_blank" rel="noreferrer"><span className="name">{c.title}</span></a>)}</Group></>}
      <button className="btn" onClick={async () => { if (await kept(() => createEntry(fields()))) go('diary') }}>Log again</button>
      <button className="btn" onClick={async () => { if (await kept(() => createFood({ Title: title, Description: e.Description, Calories: e.Calories, Protein: e.Protein_g, Carbs: e.Carbs_g, Fat: e.Fat_g }))) go('meals') }}>Save as meal</button>
      {live && <button className="btn warn" onClick={async () => { if (confirm(`Delete ${title}?`) && (await kept(() => deleteEntry(id)))) pop() }}>Delete</button>}
    </Screen>
  )
}

/** The numbers every form asks for; `ok` is false while one of them is no number. */
export interface Numbers { kcal: string; p: string; c: string; f: string }
export const numbersOf = (k?: number, p?: number, c?: number, f?: number): Numbers => { const s = (v?: number) => (v === undefined || v === null ? '' : String(Math.round(v * 10) / 10)); return { kcal: s(k), p: s(p), c: s(c), f: s(f) } }
export function readNumbers(v: Numbers) {
  const [kcal, p, c, f] = [num(v.kcal), num(v.p) ?? 0, num(v.c) ?? 0, num(v.f) ?? 0]
  const ok = kcal !== null && kcal >= 0 && kcal <= 8000 && [p, c, f].every((x) => x >= 0 && x <= 1000)
  return { ok, kcal: kcal ?? 0, p, c, f }
}
export function NumberFields({ v, set }: { v: Numbers; set: (v: Numbers) => void }) {
  const one = (k: keyof Numbers, name: string, unit: string) => <Field name={name} unit={unit} inputMode="decimal" value={v[k]} placeholder="0" onFocus={(e) => e.target.select()} onChange={(e) => set({ ...v, [k]: e.target.value })} />
  return <Group>{one('kcal', 'Calories', 'kcal')}{one('p', 'Protein', 'g')}{one('c', 'Carbs', 'g')}{one('f', 'Fat', 'g')}</Group>
}
export function Area({ name, value, onChange }: { name: string; value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { const t = ref.current; if (t) { t.style.height = 'auto'; t.style.height = `${t.scrollHeight}px` } }, [value])
  return <div className="row stack"><label className="foot" htmlFor={`f-${name}`}>{name}</label><textarea ref={ref} id={`f-${name}`} rows={1} value={value} onChange={(e) => onChange(e.target.value)} /></div>
}

export function EntryForm({ entry, meal, day }: { entry?: FoodEntry; meal?: MealType; day?: string }) {
  const [title, setTitle] = useState(entry ? deriveEntryTitle(entry) : '')
  const [notes, setNotes] = useState(plain(entry?.Description))
  const [m, setMeal] = useState<MealType>(entry?.Meal ?? meal ?? mealNow())
  const [at, setAt] = useState(() => { const now = toInput(entry?.DateTime ?? new Date().toISOString()); return day && !entry ? `${day}${now.slice(10)}` : now })
  const [v, setV] = useState(() => (entry ? numbersOf(entry.Calories, entry.Protein_g, entry.Carbs_g, entry.Fat_g) : numbersOf()))
  const r = readNumbers(v)
  const ok = r.ok && !!title.trim() && !!at
  async function save() {
    const next: EntryFields = { Title: title.trim(), Description: notes.trim() || title.trim(), Meal: m, DateTime: at === (entry && toInput(entry.DateTime)) ? entry!.DateTime : toStore(at), Calories: r.kcal, Protein_g: r.p, Carbs_g: r.c, Fat_g: r.f, AI_Confidence: entry?.AI_Confidence ?? 'high' }
    if (!entry) { if (!(await kept(() => createEntry(next)))) return }
    else {
      const was = numbersOf(entry.Calories, entry.Protein_g, entry.Carbs_g, entry.Fat_g)
      // Only what was changed, so a figure shown rounded is not written back rounded.
      const same: Partial<Record<keyof EntryFields, boolean>> = { Title: title === deriveEntryTitle(entry), Description: notes === plain(entry.Description), Meal: m === entry.Meal, DateTime: next.DateTime === entry.DateTime, Calories: v.kcal === was.kcal, Protein_g: v.p === was.p, Carbs_g: v.c === was.c, Fat_g: v.f === was.f, AI_Confidence: true }
      const patch = Object.fromEntries(Object.entries(next).filter(([k]) => !same[k as keyof EntryFields]))
      if (Object.keys(patch).length && !(await kept(() => updateEntry(entry.Id!, patch)))) return
    }
    pop()
  }
  return (
    <Screen title={entry ? 'Edit entry' : 'New entry'} left={<button className="text" onClick={() => pop()}>Cancel</button>} right={<button className="text" disabled={!ok} onClick={() => void save()}>{entry ? 'Save' : 'Add'}</button>}>
      <Group>
        <Area name="Name" value={title} onChange={(t) => setTitle(t.replace(/\n/g, ' '))} />
        <Pick name="Meal" value={m} options={MEALS.map((x) => [x, x] as const)} onChange={setMeal} />
        <Field name="Time" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
      </Group>
      <Head title="Nutrition" />
      <NumberFields v={v} set={setV} />
      <div style={{ height: 24 }} />
      <Group><Area name="Notes" value={notes} onChange={setNotes} /></Group>
    </Screen>
  )
}
