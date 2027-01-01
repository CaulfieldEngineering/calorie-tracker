/** The promise of the outbox: nothing lost, nothing doubled, in order. The server here is a few lines that can go away. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Hit = { method: string; path: string; key: string; body: Record<string, unknown> }
let hits: Hit[], mode: 'up' | 'down' | 'lost', refuse: number, rows: Map<number, Record<string, unknown>>, done: Map<string, unknown>

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  hits = []; mode = 'up'; refuse = 0; rows = new Map(); done = new Map()
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const say = (status: number, b?: unknown) => new Response(b === undefined ? null : JSON.stringify(b), { status })
    if (mode === 'down') throw new TypeError('Load failed')
    if (url.endsWith('/api/access')) return say(200, { key: `${(JSON.parse(init.body as string) as { deviceId: string }).deviceId}.k` })
    const h = init.headers as Record<string, string>, method = init.method!, key = h['x-request-key']
    const body = (init.body ? JSON.parse(init.body as string) : {}) as Record<string, unknown>
    if (method === 'GET') return say(200, { list: [...rows.values()] })
    hits.push({ method, path: url, key, body })
    if (refuse) return say(refuse, { error: 'no' })
    if (!done.has(key)) {
      const id = Number(url.split('/').pop())
      if (method === 'POST') { const r = { ...body, Id: 400 + rows.size }; rows.set(r.Id, r); done.set(key, r) }
      else if (method === 'PATCH') { rows.set(id, { ...rows.get(id), ...body }); done.set(key, rows.get(id)) }
      else { rows.delete(id); done.set(key, null) }
    }
    if (mode === 'lost') { mode = 'down'; throw new TypeError('Load failed') } // done there, but the answer never came
    return done.get(key) === null ? say(204) : say(200, done.get(key))
  })
})
const E = (Title: string, kcal: number) => ({ Title, Description: Title, Meal: 'Lunch' as const, DateTime: '2027-01-05T17:00:00+00:00', Calories: kcal, Protein_g: 1, Carbs_g: 2, Fat_g: 3, AI_Confidence: 'high' as const })
async function load() { const [api, out, diary] = await Promise.all([import('./api'), import('./outbox'), import('./diary')]); return { ...api, ...out, ...diary } }
const day = (m: Awaited<ReturnType<typeof load>>) => m.entriesIn('2027-01-05', '2027-01-05').map((e) => [e.Title, e.Calories])

describe('outbox', () => {
  it('keeps changes made without a connection, shows them, and sends each once in order', async () => {
    const m = await load()
    mode = 'down'
    await m.createEntry(E('Soup', 200))
    await m.flush()
    const temp = m.outbox()[0].id!
    expect(temp).toBeLessThan(0)
    await m.updateEntry(temp, { Calories: 250 })
    await m.createEntry(E('Bread', 100))
    await m.flush()
    expect(new Map(day(m) as [string, number][])).toEqual(new Map([['Soup', 250], ['Bread', 100]]))
    expect(hits).toHaveLength(0)
    mode = 'up'
    await m.flush()
    expect(m.outbox()).toHaveLength(0)
    expect(hits.map((h) => `${h.method} ${h.path}`)).toEqual(['POST /api/entries', 'PATCH /api/entries/400', 'POST /api/entries'])
    expect([...rows.values()].map((r) => [r.Title, r.Calories])).toEqual([['Soup', 250], ['Bread', 100]])
    expect(m.realId(temp)).toBe(400)
    await m.deleteEntry(temp) // a screen still open on the temporary row
    await m.flush()
    expect([...rows.keys()]).toEqual([401])
  })

  it('sends again with the same key when the answer was lost, and nothing is doubled', async () => {
    const m = await load()
    mode = 'lost'
    await m.createEntry(E('Soup', 200))
    await m.flush()
    expect(m.outbox()).toHaveLength(1)
    mode = 'up'
    await m.flush()
    expect(hits).toHaveLength(2)
    expect(hits[0].key).toBe(hits[1].key)
    expect(rows.size).toBe(1)
    expect(day(m)).toEqual([['Soup', 200]])
  })

  it('keeps a refused change until it is corrected or removed, and lets the others pass', async () => {
    const m = await load()
    refuse = 400
    await m.createEntry(E('Bad', 1))
    await m.flush()
    expect(m.outbox()[0].error).toBe('no')
    refuse = 0
    await m.createEntry(E('Good', 2))
    await m.flush()
    expect(m.outbox().map((i) => i.label)).toEqual(['Bad'])
    await m.updateEntry(m.outbox()[0].id!, { Title: 'Fixed' })
    await m.flush()
    expect(m.outbox()).toHaveLength(0)
    expect([...rows.values()].map((r) => r.Title)).toEqual(['Good', 'Fixed'])
    expect(new Set(hits.map((h) => h.key)).size).toBe(3)
  })

  it('changes the real row when a screen still holds the temporary Id', async () => {
    const m = await load()
    mode = 'down'
    await m.createEntry(E('Soup', 200))
    const temp = m.outbox()[0].id!
    await m.flush()
    mode = 'up'
    await m.flush()
    await m.add({ kind: 'entry-edit', method: 'PATCH', path: `/api/entries/${temp}`, id: temp, body: { Calories: 210 }, label: 'Soup' })
    await m.flush()
    expect(hits.at(-1)!.path).toMatch(/entries\/400$/)
    expect(m.outbox()).toHaveLength(0)
  })
  it('sends what is added while it is sending', async () => {
    const m = await load()
    await Promise.all(['a', 'b', 'c', 'd'].map((t) => m.createEntry(E(t, 1))))
    await m.flush()
    expect(m.outbox()).toHaveLength(0)
    expect(rows.size).toBe(4)
  })
})
