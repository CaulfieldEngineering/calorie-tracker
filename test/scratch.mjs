// A home server on its own made-up data, for the screen checks and the simulator: node test/scratch.mjs [port] [dir]
// The chat's model is not reached from here, so only messages that need none are answered with food.
import { spawn } from 'node:child_process'
import { rmSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export async function scratch(port = 4594, dir = path.join(root, 'data', 'scratch'), keep = false) {
  if (!keep) rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'config.json'), '{}')
  const child = spawn(process.execPath, [path.join(root, 'server/dist/server.mjs')], { stdio: 'inherit', env: { ...process.env, TZ: process.env.TZ ?? 'America/New_York', CAL_PORT: String(port), CAL_DATA_DIR: dir, CAL_CONFIG: path.join(dir, 'config.json'), CLAUDE_BIN: 'none' } })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break } catch { await new Promise((r) => setTimeout(r, 100)) } }
  const json = { accept: 'application/json', 'content-type': 'application/json' }
  const { key } = await (await fetch(`${base}/api/access`, { method: 'POST', headers: json, body: JSON.stringify({ deviceId: 'SCRATCH000' }) })).json()
  const api = async (method, p, body) => { const r = await fetch(base + p, { method, headers: { ...json, 'x-device-key': key }, body: body && JSON.stringify(body) }); const t = await r.text(); return t ? JSON.parse(t) : null }
  return { base, api, child, stop: () => new Promise((r) => { child.once('exit', r); child.kill() }) }
}

const FOODS = [['Greek Yogurt with Berries and Granola', 'Breakfast', 8, 320, 24, 38, 8], ['Black Coffee', 'Drink', 8.2, 5, 0, 1, 0], ['Turkey and Swiss Sandwich', 'Lunch', 12.5, 430, 28, 30, 21], ['Chicken Burrito Bowl with Rice, Black Beans, Corn Salsa and Guacamole', 'Dinner', 18.5, 780, 48, 82, 28], ['Apple', 'Snack', 15, 95, 0, 25, 0]]
export async function seed(api) {
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d }
  for (let n = 9; n >= 0; n--) for (const [t, meal, h, k, p, c, f] of FOODS) {
    if (n % 4 === 3 && meal === 'Snack') continue
    const d = day(n); d.setHours(Math.floor(h), (h % 1) * 60, 0, 0)
    await api('POST', '/api/entries', { Title: t, Description: `**${t}**\n\n- One usual portion\n- Estimated`, Meal: meal, DateTime: `${d.toISOString().slice(0, 19)}+00:00`, Calories: k + n * 7, Protein_g: p, Carbs_g: c, Fat_g: f, AI_Confidence: 'medium' })
  }
  await api('POST', '/api/meals', { title: 'Protein Shake', description: 'Two scoops with water', calories: 240, protein: 48, carbs: 6, fat: 3 })
  await api('PUT', '/api/settings', { dailyKcal: 1900, heightCm: 180, birthDate: '1985-06-01', sex: 'male', weightLb: 200 })
  for (let n = 20; n >= 0; n -= 2) await api('POST', '/api/weights', { date: day(n).toISOString().slice(0, 10), lbs: 198 + n / 5, source: 'app' })
  for (const text of ['two eggs 140 cal and toast 90 cal', 'how am I doing', 'undo']) await api('POST', '/api/chat', { message: { content: text }, clientNow: new Date().toISOString().slice(0, 19) + 'Z' })
}
if (process.argv[1] === fileURLToPath(import.meta.url)) { const s = await scratch(Number(process.argv[2]) || undefined, process.argv[3]); await seed(s.api); console.log('ready', s.base) }
