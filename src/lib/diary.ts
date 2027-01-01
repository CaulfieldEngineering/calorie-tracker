/**
 * The diary as the phone knows it: the rows the server last gave, kept for reading without a connection, with the
 * changes that still wait in the outbox laid over them. Screens read it with useEntries(); Apple Health is written only
 * from rows the server has (confirmedEntries in api.ts).
 */
import { kvGet, kvWrite } from './kv'
import { isSending, outbox, realId } from './outbox'
import { entryLocalDate, localOffsetMinutes } from './time'
import type { FoodEntry } from './types'

/** Fired with the days whose entries changed. */
export const ENTRIES_CHANGED_EVENT = 'ct:entries-changed'

const rows = new Map<number, FoodEntry>()
let version = 0
let loading: Promise<void> | null = null
export const diaryVersion = () => version
/** The day it was eaten on, by the clock of that day (summer or winter time). */
export const dayOf = (e: FoodEntry) => entryLocalDate(e.DateTime, localOffsetMinutes(new Date(e.DateTime)))

export function loadDiary(): Promise<void> {
  loading ??= kvGet<FoodEntry[]>('diary').then((list) => { for (const r of list ?? []) if (!rows.has(r.Id!)) rows.set(r.Id!, r) }).catch(() => {})
  return loading
}
let timer: ReturnType<typeof setTimeout> | undefined
function keep() {
  version++
  clearTimeout(timer)
  timer = setTimeout(() => void kvWrite({ diary: [...rows.values()] }).catch(() => {}), 300)
}
export const announce = (days: string[]) => window.dispatchEvent(new CustomEvent(ENTRIES_CHANGED_EVENT, { detail: { days: [...new Set(days)] } }))

/** The server's whole answer for these days takes the place of what was known. Tells whether anything differed. */
export function setDays(from: string, to: string, offset: number, list: FoodEntry[]): boolean {
  const before = [...rows.values()].filter((r) => { const d = entryLocalDate(r.DateTime, offset); return d >= from && d <= to })
  const mark = (l: FoodEntry[]) => l.map((r) => JSON.stringify([r.Id, r.DateTime, r.Title, r.Meal, r.Description, r.Calories, r.Protein_g, r.Carbs_g, r.Fat_g])).sort()
  const a = mark(before), b = mark(list)
  for (const r of before) rows.delete(r.Id!)
  for (const r of list) rows.set(r.Id!, r)
  keep()
  const was = new Set(a), is = new Set(b)
  const days = [...before.filter((_, i) => !is.has(mark([before[i]])[0])), ...list.filter((r) => !was.has(mark([r])[0]))].map(dayOf)
  if (days.length) announce(days)
  return days.length > 0
}
export function putEntry(e: FoodEntry) {
  const old = rows.get(e.Id!)
  rows.set(e.Id!, e)
  keep()
  announce([dayOf(e), ...(old ? [dayOf(old)] : [])])
}
export function removeEntry(id: number) {
  const old = rows.get(id)
  rows.delete(id)
  keep()
  if (old) announce([dayOf(old)])
}

/** What the person sees for these days, waiting changes included, oldest first. */
export function entriesIn(from: string, to: string): FoodEntry[] {
  const m = new Map(rows)
  const twin = (e: FoodEntry) => [...rows.values()].some((r) => r.Title === e.Title && r.Calories === e.Calories && new Date(r.DateTime).getTime() === new Date(e.DateTime).getTime())
  for (const i of outbox()) {
    if (i.kind === 'entry-new') { if (!m.has(realId(i.id!)) && !(isSending(i.key) && twin(i.body as FoodEntry))) m.set(i.id!, { ...(i.body as FoodEntry), Id: i.id }) } // it is up already when its real Id is here, or when a read came back before its own answer
    else if (i.kind === 'entry-edit' && !i.error && m.has(i.id!)) m.set(i.id!, { ...m.get(i.id!)!, ...(i.body as Partial<FoodEntry>) })
    else if (i.kind === 'entry-delete' && !i.error) m.delete(i.id!)
  }
  return [...m.values()].filter((r) => dayOf(r) >= from && dayOf(r) <= to).sort((a, b) => new Date(a.DateTime).getTime() - new Date(b.DateTime).getTime() || a.Id! - b.Id!)
}
export const entryById = (id: number) => entriesIn('0000', '9999').find((e) => e.Id === id)

export interface Totals { kcal: number; p: number; c: number; f: number }
export const totals = (list: FoodEntry[]): Totals => list.reduce((a, e) => ({ kcal: a.kcal + Number(e.Calories ?? 0), p: a.p + Number(e.Protein_g ?? 0), c: a.c + Number(e.Carbs_g ?? 0), f: a.f + Number(e.Fat_g ?? 0) }), { kcal: 0, p: 0, c: 0, f: 0 })
