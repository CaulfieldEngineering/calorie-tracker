// One-off recovery (2026-11-30): the hosted Supabase project is unreachable, so the food log is rebuilt from
// the copy Health Sync kept in Joe's vault (Databases/Food Log, rows with a "Tracker id"). Each row keeps its
// tracker id as the entry Id, so Health Sync keeps matching. The vault has no time of day, so entries get the
// meal's usual time (Breakfast 8:00, Lunch 12:30, Dinner 18:30, Snack 15:00, Drink 10:00), America/New_York.
// Run: node scripts/import-from-vault.mjs [--replace]   (without --replace an existing Id is left alone)
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const VAULT = process.env.VAULT || 'C:/Users/<you>/Dropbox/Blocks Vault'
const DIR = path.join(VAULT, 'Databases/Food Log')
const DATA = process.env.CAL_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data')
fs.mkdirSync(DATA, { recursive: true })
const db = new DatabaseSync(path.join(DATA, 'tracker.sqlite'))
db.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS rows (tbl TEXT NOT NULL, id INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (tbl, id));
  CREATE TABLE IF NOT EXISTS seq (tbl TEXT PRIMARY KEY, last INTEGER NOT NULL);`)
const replace = process.argv.includes('--replace')

const MEAL = { Breakfast: 'Breakfast', Lunch: 'Lunch', Dinner: 'Dinner', Snacks: 'Snack', Snack: 'Snack', Drinks: 'Drink', Drink: 'Drink' }
const TIME = { Breakfast: '08:00', Lunch: '12:30', Dinner: '18:30', Snack: '15:00', Drink: '10:00' }

function offsetFor(date, hhmm) {
  // Offset of America/New_York at that local wall time, as +/-HH:MM.
  const probe = new Date(`${date}T${hhmm}:00Z`)
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(probe)
  const tz = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT-5'
  const m = tz.match(/GMT([+-])(\d+)/)
  return `${m[1]}${String(m[2]).padStart(2, '0')}:00`
}
const unq = (v) => String(v ?? '').trim().replace(/^"(.*)"$/s, '$1').replace(/\\"/g, '"')

let made = 0, skipped = 0, bad = 0
const put = db.prepare('INSERT OR REPLACE INTO rows (tbl,id,json) VALUES (?,?,?)')
const has = db.prepare('SELECT 1 FROM rows WHERE tbl = ? AND id = ?')
for (const f of fs.readdirSync(DIR)) {
  if (!f.endsWith('.md')) continue
  const text = fs.readFileSync(path.join(DIR, f), 'utf8')
  const fm = text.match(/^---\n([\s\S]*?)\n---/)?.[1]
  if (!fm || !/^Tracker id:/m.test(fm)) continue
  const get = (k) => { const m = fm.match(new RegExp(`^${k.replace(/[()]/g, '\\$&')}:\\s*(.*)$`, 'm')); return m ? unq(m[1]) : '' }
  const id = Number(get('Tracker id'))
  const date = get('Date')
  const meal = MEAL[get('Meal Type')]
  const title = get('Item (Actual)')
  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !meal || !title) { bad++; continue }
  if (!replace && has.get('FoodEntries', id)) { skipped++; continue }
  const time = TIME[meal]
  const n = (k) => { const v = Number(get(k)); return Number.isFinite(v) ? v : 0 }
  const when = new Date(`${date}T${time}:00${offsetFor(date, time)}`).toISOString()
  const row = {
    Id: id, Title: title, Description: `**${title}**`, Meal: meal,
    Calories: n('Calories (Actual)'), Protein_g: n('Protein (g)'), Carbs_g: n('Carbs (g)'), Fat_g: n('Fat (g)'),
    AI_Confidence: 'medium', Photos: null, Citations: null, DateTime: when, CreatedAt: when, UpdatedAt: when, Source: null,
  }
  put.run('FoodEntries', id, JSON.stringify(row))
  made++
}
const max = db.prepare("SELECT COALESCE(MAX(id),0) AS m FROM rows WHERE tbl='FoodEntries'").get().m
db.prepare('INSERT INTO seq (tbl,last) VALUES (?,?) ON CONFLICT(tbl) DO UPDATE SET last = MAX(last, excluded.last)').run('FoodEntries', max)
console.log(`imported ${made}, already there ${skipped}, unreadable ${bad}; highest Id ${max}`)
