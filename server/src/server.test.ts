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
    expect(last(await say('a bowl of my soup'))).toMatch(/nothing was logged/)
    expect(await day()).toHaveLength(n)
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
