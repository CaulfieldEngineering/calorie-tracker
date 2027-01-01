// @vitest-environment node
/** The real server, built, on a scratch store: chat without a model, edits, deletes, and a change sent twice. */
import { spawn, type ChildProcess } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const PORT = 4593
const BASE = `http://127.0.0.1:${PORT}`
const dir = mkdtempSync(join(tmpdir(), 'cal-home-test-'))
let child: ChildProcess
let key = ''
const NOW = '2027-01-05T12:10:00-05:00'
type J = any // eslint-disable-line @typescript-eslint/no-explicit-any
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; j: J }> {
  const r = await fetch(BASE + path, { method, headers: { accept: 'application/json', 'content-type': 'application/json', ...(key ? { 'x-device-key': key } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
  const t = await r.text()
  return { status: r.status, j: t ? JSON.parse(t) : null }
}
const say = (text: string, k?: string) => call('POST', '/api/chat', { message: { content: text }, clientNow: NOW }, k ? { 'x-request-key': k } : {})
const day = async () => (await call('GET', '/api/entries?from=2027-01-05&to=2027-01-05&offsetMinutes=-300')).j.list as J[]
const last = (r: { j: J }) => r.j.rows.at(-1).Content as string

beforeAll(async () => {
  execFileSync(process.execPath, ['server/build.mjs'])
  child = spawn(process.execPath, ['server/dist/server.mjs'], { env: { ...process.env, CAL_PORT: String(PORT), CAL_DATA_DIR: dir, CAL_CONFIG: join(dir, 'none.json'), CLAUDE_BIN: join(dir, 'no-such-program') }, stdio: 'ignore' })
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 100)) }
  key = (await call('POST', '/api/access', { deviceId: 'ABCDEFGHJK' })).j.key
}, 60_000)
afterAll(async () => { const gone = new Promise((r) => child.once('exit', r)); child.kill(); await gone; rmSync(dir, { recursive: true, force: true }) })

describe('the home server', () => {
  it('needs a paired device and its own name', async () => {
    expect((await call('GET', '/api/entries', undefined, { 'x-device-key': 'nope' })).status).toBe(401)
    const r = await new Promise<number>((ok) => { void import('node:http').then((h) => h.get({ port: PORT, host: '127.0.0.1', path: '/api/health', headers: { host: 'evil.example' } }, (x) => { x.resume(); ok(x.statusCode ?? 0) })) })
    expect(r).toBe(421)
  })
  it('logs food with its calories and gives the day', async () => {
    const r = await say('eggs 140 cal, 12g protein and toast 90 cal')
    expect(r.j.asked).toBe(false)
    expect(last(r)).toBe('Today: 230 calories.')
    expect((await day()).map((e) => [e.Title, e.Calories, e.Meal]).sort()).toEqual([['Eggs', 140, 'Lunch'], ['Toast', 90, 'Lunch']])
  })
  it('makes a change once however often it is sent', async () => {
    const a = await say('apple 95 cal', 'key-apple-1'), b = await say('apple 95 cal', 'key-apple-1')
    expect(b.j).toEqual(a.j)
    const both = await Promise.all([say('pear 100 cal', 'key-pear-1'), say('pear 100 cal', 'key-pear-1')])
    expect(both[0].j).toEqual(both[1].j)
    expect((await day()).filter((e) => /apple|pear/i.test(e.Title))).toHaveLength(2)
  })
  it('logs a food it knows, and undoes it', async () => {
    await call('POST', '/api/meals', { title: 'Protein bar', calories: 200, protein: 20, carbs: 22, fat: 7 })
    const r = await say('2x protein bar')
    expect(r.j.asked).toBe(false)
    expect((await day()).find((e) => /bar/i.test(e.Title))).toMatchObject({ Calories: 400, Protein_g: 40 })
    await say('undo')
    expect((await day()).some((e) => /bar/i.test(e.Title))).toBe(false)
    expect(last(await say('undo'))).toMatch(/nothing to undo/)
  })
  it('edits and deletes, and says when a row is gone', async () => {
    const toast = (await day()).find((e) => e.Title === 'Toast')
    expect((await call('PATCH', `/api/entries/${toast.Id}`, { Calories: 110 })).j.Calories).toBe(110)
    expect((await call('DELETE', `/api/entries/${toast.Id}`)).status).toBe(204)
    expect((await call('PATCH', `/api/entries/${toast.Id}`, { Calories: 1 })).status).toBe(404)
    expect(last(await say('total'))).toBe('Today: 335 calories. Protein 12 g, carbs 0 g, fat 0 g.')
  })
  it('says so and logs nothing when the model cannot be reached', async () => {
    const n = (await day()).length
    const r = await say('a bowl of my soup')
    expect(r.status).toBe(424)
    expect(r.j.error).toMatch(/nothing was logged/)
    expect((await call('GET', '/api/chathistory?limit=60')).j.list.some((m: J) => m.Content === 'a bowl of my soup')).toBe(false)
    expect(await day()).toHaveLength(n)
  })
  it('knows a saved meal by its whole name, whatever words are in it', async () => {
    await call('POST', '/api/meals', { title: 'No Bake Cookies', calories: 180 })
    await call('POST', '/api/meals', { title: 'Breakfast Burrito', calories: 520 })
    expect((await say('no bake cookies')).j.asked).toBe(false)
    expect((await say('breakfast burrito')).j.asked).toBe(false)
    const d = await day()
    expect(d.filter((e) => e.Title === 'No Bake Cookies' || e.Title === 'Breakfast Burrito').map((e) => e.Calories).sort()).toEqual([180, 520])
    for (const e of d) if (e.Calories === 180 || e.Calories === 520) await call('DELETE', `/api/entries/${e.Id}`)
  })
  it('does not take back a weight that was deleted here', async () => {
    const up = () => call('POST', '/api/weights', { samples: [{ uuid: 'AAAA-1', date: '2027-01-05T12:30:00Z', kg: 80 }] })
    expect((await up()).j.added).toBe(1)
    const row = (await call('GET', '/api/weights')).j.list.find((w: J) => w.HKUUID === 'AAAA-1')
    await call('DELETE', `/api/weights/${row.Id}`)
    expect((await up()).j.added).toBe(0)
  })
  it('keeps water: added here, and mirrored from Apple Health', async () => {
    const put = (samples: J[]) => call('PUT', '/api/water/health', { from: '2027-01-05T05:00:00Z', to: '2027-01-06T05:00:00Z', samples })
    const water = async () => (await call('GET', '/api/water?from=2027-01-05&to=2027-01-05&offsetMinutes=-300')).j.list.map((w: J) => w.oz)
    const a = { uuid: 'W1', date: '2027-01-05T14:00:00Z', ml: 236.588, source: 'Bottle' }, b = { uuid: 'W2', date: '2027-01-05T15:00:00Z', ml: 473.176, source: 'Bottle' }
    expect((await put([a, b])).j).toEqual({ added: 2, removed: 0 })
    expect((await put([a, b])).j).toEqual({ added: 0, removed: 0 })
    const r = await say('16 oz of water')
    expect(r.j.asked).toBe(false)
    expect(last(r)).toMatch(/^Water today: 40 of 100 oz/)
    expect((await water()).sort()).toEqual([16, 16, 8])
    expect((await put([a, { ...b, uuid: 'W3', ml: 354.882 }])).j).toEqual({ added: 1, removed: 1 })
    expect((await water()).sort()).toEqual([12, 16, 8])
    const list = (await call('GET', '/api/water')).j.list as J[]
    expect((await call('DELETE', `/api/water/${list.find((w) => w.HKUUID === 'W1').Id}`)).status).toBe(409)
    await say('undo')
    expect((await water()).sort()).toEqual([12, 8])
    expect(last(await say('how much water today?'))).toMatch(/^Water today: 20 of 100 oz/)
    await put([])
    expect(await water()).toEqual([])
  })
  it('puts a summer day on the summer clock', async () => {
    const r = await call('POST', '/api/chat', { message: { content: 'plum 40 cal' }, clientNow: '2027-03-14T12:00:00-04:00', zone: 'America/New_York' })
    expect(r.status).toBe(200)
    await call('POST', '/api/chat', { message: { content: 'fig 41 cal yesterday at 7:30 pm' }, clientNow: '2027-03-15T12:00:00-04:00', zone: 'America/New_York' })
    await call('POST', '/api/chat', { message: { content: 'date 42 cal yesterday at 7:30 pm' }, clientNow: '2027-03-14T12:00:00-04:00', zone: 'America/New_York' })
    const at = (await call('GET', '/api/entries?from=2027-03-12&to=2027-03-15&offsetMinutes=-240')).j.list.map((e: J) => [e.Title, new Date(String(e.DateTime).replace(' ', 'T')).toISOString()])
    expect(Object.fromEntries(at)).toMatchObject({ Fig: '2027-03-14T23:30:00.000Z', Date: '2027-03-14T00:30:00.000Z' })
  })
  it('keeps a photo and serves it only with its signature', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const { attachment } = (await call('POST', '/api/upload-images', { image: `data:image/png;base64,${png}` })).j
    expect((await fetch(BASE + attachment.signedUrl)).status).toBe(200)
    expect((await fetch(`${BASE}/files/${attachment.path}`)).status).toBe(403)
  })
  it('has no target until one is set, and can clear it', async () => {
    expect((await call('GET', '/api/settings')).j.settings).toBeNull()
    await call('PUT', '/api/settings', { dailyKcal: 1000 })
    expect(last(await say('total'))).toMatch(/335 calories, 665 left/)
    expect((await call('PUT', '/api/settings', { dailyKcal: null })).j.settings.dailyKcal).toBeNull()
  })
  it('names no outside service in its bundle', () => {
    expect(readFileSync('server/dist/server.mjs', 'utf8')).not.toMatch(/openrouter\.ai|supabase\.co|vercel\.app|tavily/i)
  })
})
