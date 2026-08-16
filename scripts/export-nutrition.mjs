#!/usr/bin/env node
/**
 * Export nutrition history to CSV — date vs macros, no descriptions.
 *
 * Writes two files (Excel opens both directly):
 *   nutrition-daily.csv    one row per local day: totals + entry count
 *   nutrition-entries.csv  one row per entry: date, time, meal, macros
 *
 * Run:  node --env-file=.env.local scripts/export-nutrition.mjs
 *
 * Options:
 *   --from=YYYY-MM-DD   earliest local day (default: all history)
 *   --to=YYYY-MM-DD     latest local day   (default: today)
 *   --tz=-240           local offset in MINUTES from UTC; default is this
 *                       machine's current offset. FoodEntries.DateTime is
 *                       stored as real UTC, so this is what decides which day
 *                       a late-evening meal belongs to — the same rule the
 *                       Diary uses (see src/lib/time.ts `entryLocalDate`).
 *   --out=DIR           output directory (default: cwd)
 *
 * Needs SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (server-only keys — the
 * service role bypasses RLS, which is how the rest of the API reads this
 * table). Nothing is written back; this is read-only.
 */

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const BASE = process.env.SUPABASE_URL?.replace(/\/$/, '')
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

if (!BASE || !KEY) {
  console.error(
    '[export-nutrition] missing env. Need SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.\n' +
      'Run with: node --env-file=.env.local scripts/export-nutrition.mjs',
  )
  process.exit(1)
}

function arg(name, fallback = null) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const FROM = arg('from')
const TO = arg('to')
const OUT_DIR = arg('out', process.cwd())
// Date#getTimezoneOffset is minutes *behind* UTC, i.e. inverted from ours.
const TZ = Number(arg('tz', String(-new Date().getTimezoneOffset())))

if (!Number.isFinite(TZ)) {
  console.error('[export-nutrition] --tz must be a number of minutes, e.g. --tz=-240 for EDT.')
  process.exit(1)
}

const auth = { apikey: KEY, authorization: `Bearer ${KEY}` }

/** Parse the stored "YYYY-MM-DD HH:mm:ss+00:00" (real UTC) into a Date. */
function parseEntryDateTime(value) {
  if (typeof value !== 'string') return new Date(NaN)
  // Space-separated form isn't valid ISO in every engine; normalise it.
  const iso = value.includes('T') ? value : value.replace(' ', 'T')
  const d = new Date(/[+-]\d{2}:?\d{2}$|Z$/.test(iso) ? iso : `${iso}Z`)
  return d
}

/** Local calendar day of a UTC instant, per the app's own rule. */
function localDay(raw, offsetMinutes) {
  const d = parseEntryDateTime(raw)
  if (Number.isNaN(d.getTime())) return ''
  const shifted = new Date(d.getTime() + offsetMinutes * 60_000)
  return shifted.toISOString().slice(0, 10)
}

/** Local HH:mm of a UTC instant. */
function localTime(raw, offsetMinutes) {
  const d = parseEntryDateTime(raw)
  if (Number.isNaN(d.getTime())) return ''
  const shifted = new Date(d.getTime() + offsetMinutes * 60_000)
  return shifted.toISOString().slice(11, 16)
}

function num(v) {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : 0
}

/** Page through PostgREST — it caps rows per response, so never one-shot it. */
async function fetchAllEntries() {
  const cols = 'Id,DateTime,Meal,Calories,Protein_g,Carbs_g,Fat_g'
  const pageSize = 1000
  const rows = []
  for (let offset = 0; ; offset += pageSize) {
    const url = `${BASE}/rest/v1/FoodEntries?select=${cols}&order=DateTime.asc&limit=${pageSize}&offset=${offset}`
    const res = await fetch(url, { headers: auth })
    if (!res.ok) {
      throw new Error(`${res.status} ${res.statusText}: ${(await res.text()).slice(0, 300)}`)
    }
    const page = await res.json()
    rows.push(...page)
    process.stderr.write(`\r[export-nutrition] fetched ${rows.length} entries…`)
    if (page.length < pageSize) break
  }
  process.stderr.write('\n')
  return rows
}

function csv(header, rows) {
  const esc = (v) => {
    const s = v == null ? '' : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [header.join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n') + '\n'
}

const entries = await fetchAllEntries()
if (entries.length === 0) {
  console.error('[export-nutrition] no entries returned — nothing to write.')
  process.exit(1)
}

// Bucket by local day, dropping rows outside the requested window.
const byDay = new Map()
const entryRows = []
let skipped = 0

for (const e of entries) {
  const day = localDay(e.DateTime, TZ)
  if (!day) {
    skipped++
    continue
  }
  if (FROM && day < FROM) continue
  if (TO && day > TO) continue

  const cal = num(e.Calories)
  const p = num(e.Protein_g)
  const c = num(e.Carbs_g)
  const f = num(e.Fat_g)

  entryRows.push([day, localTime(e.DateTime, TZ), e.Meal ?? '', cal, p, c, f])

  const acc = byDay.get(day) ?? { cal: 0, p: 0, c: 0, f: 0, n: 0 }
  acc.cal += cal
  acc.p += p
  acc.c += c
  acc.f += f
  acc.n += 1
  byDay.set(day, acc)
}

const days = [...byDay.keys()].sort()
const round = (n) => Math.round(n * 10) / 10

const dailyRows = days.map((d) => {
  const t = byDay.get(d)
  return [d, round(t.cal), round(t.p), round(t.c), round(t.f), t.n]
})

const dailyPath = join(OUT_DIR, 'nutrition-daily.csv')
const entriesPath = join(OUT_DIR, 'nutrition-entries.csv')

writeFileSync(
  dailyPath,
  csv(['Date', 'Calories', 'Protein_g', 'Carbs_g', 'Fat_g', 'Entries'], dailyRows),
)
writeFileSync(
  entriesPath,
  csv(['Date', 'Time', 'Meal', 'Calories', 'Protein_g', 'Carbs_g', 'Fat_g'], entryRows),
)

const totalKcal = dailyRows.reduce((s, r) => s + r[1], 0)
console.log(
  [
    '',
    `[export-nutrition] ${entryRows.length} entries across ${days.length} days` +
      (days.length ? ` (${days[0]} → ${days[days.length - 1]})` : ''),
    `[export-nutrition] mean ${days.length ? Math.round(totalKcal / days.length) : 0} kcal/day` +
      ` · tz offset ${TZ >= 0 ? '+' : ''}${TZ} min`,
    skipped ? `[export-nutrition] ${skipped} row(s) had an unparseable DateTime and were skipped` : '',
    `[export-nutrition] wrote ${dailyPath}`,
    `[export-nutrition] wrote ${entriesPath}`,
  ]
    .filter(Boolean)
    .join('\n'),
)
