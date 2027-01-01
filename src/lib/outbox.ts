/**
 * Every change goes through here. It is written to the phone first, then sent; it leaves the phone only when the server
 * has answered. With no answer it waits and goes up later, in order, with the same key, and the server does a key once
 * (server/src/requests.ts). So nothing is lost and nothing is doubled.
 *  - A new row has a temporary Id below zero until the server gives its own; later changes to it are rewritten.
 *  - A change the server refuses stays in the list, marked, until the person retries or removes it.
 */
import { kvEntries, kvWrite } from './kv'
import { call, Refused, Unreachable } from './net'

export type Kind = 'chat' | 'entry-new' | 'entry-edit' | 'entry-delete' | 'food-new' | 'food-edit' | 'food-delete' | 'weight-new' | 'weight-delete' | 'water-new' | 'water-delete'
export interface Item {
  key: string
  n: number
  kind: Kind
  method: 'POST' | 'PATCH' | 'DELETE'
  path: string
  body?: unknown
  /** The row this makes, changes or removes; below zero until it is up. */
  id?: number
  at: number
  /** What the list calls it. */
  label: string
  error?: string
  tries?: number
}
type Done = (item: Item, answer: unknown) => void | Promise<void>

const P = 'out:'
let items: Item[] = []
let applied: Done = () => {}
let waiting = new Map<string, { ok: (v: unknown) => void; no: (e: unknown) => void }>()
let listeners: (() => void)[] = []
const made = new Map<number, number>()
/** The server's Id of a row that had a temporary one when a screen opened it. */
export const realId = (id: number) => made.get(id) ?? id
let snapshot: Item[] = []
const changed = () => { snapshot = [...items]; for (const f of listeners) f() }
const slot = (i: Item) => P + String(i.n).padStart(15, '0')

export const outbox = () => snapshot
export function onOutbox(fn: () => void): () => void {
  listeners.push(fn)
  return () => { listeners = listeners.filter((f) => f !== fn) }
}
/** What to do with an answer (api.ts puts it into the diary kept on the phone). */
export const onDone = (fn: Done) => { applied = fn }

let loading: Promise<void> | null = null
export function loadOutbox(): Promise<void> {
  loading ??= kvEntries<Item>(P).then((list) => {
    items = [...list.map(([, v]) => v), ...items].sort((a, b) => a.n - b.n)
    changed()
  })
  return loading
}
/** For tests: as if the app had been closed and opened. */
export function forgetOutbox() { items = []; loading = null; waiting = new Map(); sending = null; changed() }

const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
let last = 0
const nextN = () => (last = Math.max(Date.now() * 1000, last + 1, (items.at(-1)?.n ?? 0) + 1))
export const tempId = () => -nextN()

/** Keeps a change and starts sending. Resolves once it is safe on the phone; `answer` settles when the server replies. */
export async function add(c: Omit<Item, 'key' | 'n' | 'at'>): Promise<{ key: string; answer: Promise<unknown> }> {
  await loadOutbox()
  const item: Item = { ...c, key: newKey(), n: nextN(), at: Date.now() }
  const settle = () => { // the row may have got its own Id since the screen opened it
    const real = item.id === undefined ? undefined : made.get(item.id)
    if (real === undefined) return false
    item.path = item.path.replace(String(item.id), String(real))
    item.id = real
    return true
  }
  settle()
  await kvWrite({ [slot(item)]: item })
  while (settle()) await kvWrite({ [slot(item)]: item })
  items.push(item)
  const answer = new Promise((ok, no) => waiting.set(item.key, { ok, no }))
  answer.catch(() => {})
  changed()
  void flush()
  return { key: item.key, answer }
}

export async function retry(key: string) {
  const i = items.find((x) => x.key === key)
  if (!i) return
  if (i.error) i.key = newKey() // the server would give its old answer to the old key
  i.error = undefined
  i.tries = 0
  await kvWrite({ [slot(i)]: i })
  changed()
  void flush()
}

/** Corrects a refused new row and sends it again, as a new request. */
export async function amend(key: string, patch: object) {
  const i = items.find((x) => x.key === key)
  if (!i) return
  i.body = { ...(i.body as object), ...patch }
  await retry(i.key)
}

/** Takes a refused or waiting change off the phone; later changes to a row that was never made go with it. */
export async function drop(key: string) {
  const i = items.find((x) => x.key === key)
  if (!i || sendingKey === key) return
  const gone = i.kind.endsWith('-new') ? items.filter((x) => x.id === i.id) : [i]
  await kvWrite({}, gone.map(slot))
  items = items.filter((x) => !gone.includes(x))
  changed()
}

let sending: Promise<void> | null = null
let again = false
let sendingKey: string | null = null
export const isSending = (key: string) => sendingKey === key
export function flush(): Promise<void> {
  again = true
  sending ??= (async () => { while (again) { again = false; await run() } })().finally(() => { sending = null })
  return sending
}

async function run() {
  await loadOutbox()
  for (;;) {
    // A change to a row whose making was refused cannot go before it.
    const stuck = new Set(items.filter((x) => x.error && x.kind.endsWith('-new')).map((x) => x.id))
    const i = items.find((x) => !x.error && !(stuck.has(x.id) && !x.kind.endsWith('-new')))
    if (!i) return
    sendingKey = i.key
    changed()
    try {
      const answer = await call<unknown>(i.path, { method: i.method, body: i.body, key: i.key, timeout: i.kind === 'chat' ? 180_000 : 20_000 })
      const real = (answer as { Id?: number } | undefined)?.Id ?? (answer as { entry?: { Id?: number } } | undefined)?.entry?.Id
      const later: Record<string, Item> = {}
      if (i.kind.endsWith('-new') && i.id !== undefined && real !== undefined) {
        made.set(i.id, real)
        for (const x of items) if (x !== i && x.id === i.id) { x.path = x.path.replace(String(i.id), String(real)); x.id = real; later[slot(x)] = x }
      }
      await applied(i, answer)
      await kvWrite(later, [slot(i)])
      items = items.filter((x) => x !== i)
      waiting.get(i.key)?.ok(answer)
      waiting.delete(i.key)
    } catch (e) {
      if (e instanceof Refused && e.status === 404 && i.kind.endsWith('-delete')) {
        await kvWrite({}, [slot(i)]) // it is gone already, which is what was wanted
        items = items.filter((x) => x !== i)
        await applied(i, undefined)
        waiting.get(i.key)?.ok(undefined)
      } else if (e instanceof Refused && (e.status < 500 || (i.tries = (i.tries ?? 0) + 1) >= 5)) {
        i.error = e.message
        await kvWrite({ [slot(i)]: i })
        waiting.get(i.key)?.no(e)
      } else {
        waiting.get(i.key)?.no(e instanceof Refused ? new Unreachable(e.message) : e)
        waiting.delete(i.key)
        return
      }
      waiting.delete(i.key)
    } finally {
      sendingKey = null
      changed()
    }
  }
}

let started = false
/** Sends what waits: at launch, when the app comes back, when the network does, and every half minute while open. */
export function startOutbox() {
  if (started) return
  started = true
  void navigator.storage?.persist?.().catch(() => {})
  const go = () => { if (document.visibilityState === 'visible') void flush() }
  void flush()
  document.addEventListener('visibilitychange', go)
  window.addEventListener('online', go)
  setInterval(go, 30_000)
}
