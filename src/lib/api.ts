/** What the screens ask for. Reads come from the server, or from the phone when there is no connection; changes go through the outbox. */
import { announce, dayOf, diaryVersion, entriesIn, entryById, loadDiary, putEntry, removeEntry, setDays } from './diary'
import { kvGet, kvWrite } from './kv'
import { call, Unreachable } from './net'
import { add, amend, drop, loadOutbox, onDone, onOutbox, outbox, realId, tempId, type Item } from './outbox'
import { localIsoNow, shiftDateString } from './time'
import type { ChatHistoryRow, FoodEntry, Meal, ToolResult } from './types'

type Days = { from: string; to: string; offsetMinutes?: number }

/** The server's own rows; throws without a connection. Apple Health is written from these. */
export async function confirmedEntries(p: Days): Promise<FoodEntry[]> {
  await loadDiary()
  const offset = p.offsetMinutes ?? -new Date().getTimezoneOffset()
  const q = new URLSearchParams({ from: p.from, to: p.to, offsetMinutes: String(offset) })
  for (let turn = 0; ; turn++) {
    const v = diaryVersion()
    const { list } = await call<{ list: FoodEntry[] }>(`/api/entries?${q}`)
    if (v !== diaryVersion() && turn < 3) continue // something changed while this was on its way
    setDays(p.from, p.to, offset, list)
    return list
  }
}
/** What the person should see: waiting changes included, and the phone's own copy when there is no connection. */
export async function listEntries(p: Days): Promise<FoodEntry[]> {
  await Promise.all([loadDiary(), loadOutbox()])
  // A day wider on each side: the server cuts days by today's clock, the screens by that day's own.
  try { await confirmedEntries({ ...p, from: shiftDateString(p.from, -1), to: shiftDateString(p.to, 1) }) } catch (e) { if (!(e instanceof Unreachable)) throw e }
  return entriesIn(p.from, p.to)
}

export type EntryFields = Pick<FoodEntry, 'Title' | 'Description' | 'Meal' | 'DateTime' | 'Calories' | 'Protein_g' | 'Carbs_g' | 'Fat_g' | 'AI_Confidence'>
export async function createEntry(e: EntryFields): Promise<void> {
  await add({ kind: 'entry-new', method: 'POST', path: '/api/entries', id: tempId(), body: { ...e, Source: 'app' }, label: e.Title || 'Entry' })
  announce([dayOf(e as FoodEntry)])
}
export async function updateEntry(id: number, patch: Partial<EntryFields>): Promise<void> {
  id = realId(id)
  const refused = outbox().find((i) => i.kind === 'entry-new' && i.id === id && i.error)
  if (refused) return amend(refused.key, patch)
  const e = entryById(id)
  await add({ kind: 'entry-edit', method: 'PATCH', path: `/api/entries/${id}`, id, body: patch, label: `${e?.Title || 'Entry'}, edited` })
}
export async function deleteEntry(id: number): Promise<void> {
  id = realId(id)
  const refused = outbox().find((i) => i.kind === 'entry-new' && i.id === id && i.error)
  if (refused) return drop(refused.key)
  const e = entryById(id)
  await add({ kind: 'entry-delete', method: 'DELETE', path: `/api/entries/${id}`, id, label: `${e?.Title || 'Entry'}, deleted` })
}

export type FoodFields = Pick<Meal, 'Title' | 'Description' | 'Calories' | 'Protein' | 'Carbs' | 'Fat'>
const foodBody = (f: FoodFields) => ({ title: f.Title, description: f.Description ?? '', calories: f.Calories, protein: f.Protein, carbs: f.Carbs, fat: f.Fat })
export async function listFoods(): Promise<Meal[]> {
  await loadOutbox()
  let list = (await kvGet<Meal[]>('foods')) ?? []
  try {
    list = (await call<{ list: Meal[] }>('/api/meals?sort=usage')).list
    await kvWrite({ foods: list })
  } catch (e) { if (!(e instanceof Unreachable)) throw e }
  const m = new Map(list.map((f) => [f.Id!, f]))
  for (const i of outbox()) {
    const b = i.body as ReturnType<typeof foodBody> | undefined
    if ((i.kind === 'food-new' || i.kind === 'food-edit') && b) m.set(i.id!, { ...m.get(i.id!), Id: i.id, Title: b.title, Description: b.description, Calories: b.calories, Protein: b.protein, Carbs: b.carbs, Fat: b.fat })
    else if (i.kind === 'food-delete' && !i.error) m.delete(i.id!)
  }
  return [...m.values()]
}
export const createFood = (f: FoodFields) => add({ kind: 'food-new', method: 'POST', path: '/api/meals', id: tempId(), body: foodBody(f), label: f.Title })
export const updateFood = (id: number, f: FoodFields) => add({ kind: 'food-edit', method: 'PATCH', path: `/api/meals/${id}`, id, body: foodBody(f), label: `${f.Title}, edited` })
export const deleteFood = (id: number, title: string) => add({ kind: 'food-delete', method: 'DELETE', path: `/api/meals/${id}`, id, label: `${title}, deleted` })

export interface WeightRow { Id: number; Date: string; Weight_kg: number; lbs: number; Source?: string | null }
export async function listWeights(): Promise<WeightRow[]> {
  await loadOutbox()
  let list = (await kvGet<WeightRow[]>('weights')) ?? []
  try {
    list = (await call<{ list: WeightRow[] }>('/api/weights')).list
    await kvWrite({ weights: list })
  } catch (e) { if (!(e instanceof Unreachable)) throw e }
  const gone = new Set(outbox().filter((i) => i.kind === 'weight-delete' && !i.error).map((i) => i.id))
  const fresh = outbox().filter((i) => i.kind === 'weight-new').map((i) => { const b = i.body as { date: string; lbs: number }; return { Id: i.id!, Date: b.date, lbs: b.lbs, Weight_kg: b.lbs / 2.2046226218 } })
  return [...fresh, ...list].filter((w) => !gone.has(w.Id)).sort((a, b) => b.Date.localeCompare(a.Date))
}
export const addWeight = (date: string, lbs: number) => add({ kind: 'weight-new', method: 'POST', path: '/api/weights', id: tempId(), body: { date, lbs, source: 'app' }, label: `Weight, ${lbs} lb` })
export const deleteWeight = (id: number) => add({ kind: 'weight-delete', method: 'DELETE', path: `/api/weights/${id}`, id, label: 'Weight, deleted' })
/** Readings from Apple Health; the server keeps each one once by its own id. */
export async function uploadWeightSamples(samples: { uuid: string; date: string; kg: number; source?: string }[]): Promise<void> {
  if (samples.length) await call('/api/weights', { method: 'POST', body: { samples } })
}

export async function listChat(before?: number): Promise<{ list: ChatHistoryRow[]; more: boolean }> {
  const q = new URLSearchParams({ limit: '60', ...(before ? { before: String(before) } : {}) })
  try {
    const r = await call<{ list: ChatHistoryRow[]; more: boolean }>(`/api/chathistory?${q}`)
    if (!before) await kvWrite({ chat: r.list })
    return r
  } catch (e) {
    if (!(e instanceof Unreachable)) throw e
    return { list: before ? [] : ((await kvGet<ChatHistoryRow[]>('chat')) ?? []), more: false }
  }
}
export interface ChatBody { message: { content: { type: string; text?: string; image_url?: { url: string } }[] }; clientNow: string }
export async function sendChat(text: string, photos: string[]): Promise<void> {
  const content = [...(text ? [{ type: 'text', text }] : []), ...photos.map((url) => ({ type: 'image_url', image_url: { url } }))]
  await add({ kind: 'chat', method: 'POST', path: '/api/chat', body: { message: { content }, clientNow: localIsoNow() } satisfies ChatBody, label: text || 'Photo' })
}

/** Fired with the new rows when the chat has answered. */
export const CHAT_EVENT = 'ct:chat'
export const readResult = (r: ChatHistoryRow): ToolResult | null => { try { return JSON.parse(r.Content ?? '') as ToolResult } catch { return null } }

onDone(async (i: Item, answer) => {
  await loadDiary()
  if (i.kind === 'entry-new' || i.kind === 'entry-edit') putEntry(answer as FoodEntry)
  else if (i.kind === 'entry-delete') removeEntry(i.id!)
  else if (i.kind === 'chat') {
    const { rows } = answer as { rows: ChatHistoryRow[] }
    for (const r of rows) {
      if (r.Role !== 'tool') continue
      const q = readResult(r)
      if (!q?.ok) continue
      if ((q.action === 'logged' || q.action === 'updated') && q.entry) putEntry(q.entry)
      else if (q.action === 'deleted' && q.before?.Id) removeEntry(q.before.Id)
    }
    const had = (await kvGet<ChatHistoryRow[]>('chat')) ?? []
    await kvWrite({ chat: [...had.filter((h) => !rows.some((r) => r.Id === h.Id)), ...rows].slice(-60) })
    window.dispatchEvent(new CustomEvent(CHAT_EVENT, { detail: rows }))
  }
})
// A waiting change shows at once: the screens listen to the one event.
let seen = ''
onOutbox(() => {
  const mark = outbox().filter((i) => i.kind.startsWith('entry')).map((i) => i.key + (i.error ?? '')).join()
  if (mark !== seen) { seen = mark; announce([]) }
})
