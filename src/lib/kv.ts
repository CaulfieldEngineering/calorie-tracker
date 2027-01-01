/**
 * Small things kept on the phone: one IndexedDB table of key and value. The outbox and the last seen diary live here
 * because photos do not fit in localStorage. Without IndexedDB (tests) it falls back to memory.
 */
const mem = new Map<string, unknown>()
let opening: Promise<IDBDatabase | null> | null = null

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  opening ??= new Promise((ok, no) => {
    const r = indexedDB.open('calories', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('kv')
    r.onsuccess = () => { r.result.onclose = () => { opening = null }; ok(r.result) }
    r.onerror = () => { opening = null; no(r.error) }
  })
  return opening
}

/** Runs one transaction and resolves when it is on disk. */
async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  try { return await once(mode, run) } catch { opening = null; return once(mode, run) } // the phone drops an open store now and then: open it again
}
async function once<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open()
  if (!db) return undefined
  return new Promise((ok, no) => {
    const t = db.transaction('kv', mode)
    const r = run(t.objectStore('kv'))
    t.oncomplete = () => ok(r ? r.result : undefined)
    t.onerror = t.onabort = () => no(t.error ?? new Error('the phone could not save'))
  })
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  if (!(await open())) return mem.get(key) as T | undefined
  return tx<T>('readonly', (s) => s.get(key) as IDBRequest<T>)
}

export async function kvEntries<T>(prefix: string): Promise<[string, T][]> {
  if (!(await open())) return [...mem].filter(([k]) => k.startsWith(prefix)) as [string, T][]
  const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`)
  const keys = (await tx('readonly', (s) => s.getAllKeys(range))) ?? []
  const vals = (await tx('readonly', (s) => s.getAll(range))) ?? []
  return keys.map((k, i) => [String(k), vals[i] as T])
}

/** Writes and removes in one transaction: all of it or none. */
export async function kvWrite(put: Record<string, unknown>, remove: string[] = []): Promise<void> {
  if (!(await open())) {
    for (const [k, v] of Object.entries(put)) mem.set(k, structuredClone(v))
    for (const k of remove) mem.delete(k)
    return
  }
  await tx('readwrite', (s) => {
    for (const [k, v] of Object.entries(put)) s.put(v, k)
    for (const k of remove) s.delete(k)
  })
}
