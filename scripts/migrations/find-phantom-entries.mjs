#!/usr/bin/env node
/**
 * Surface candidate phantom FoodEntries for human review (devnotes
 * #84 / #85 — AI logging hallucination response).
 *
 * Joe hit a regression where the AI used save_food_entries to bundle
 * 4 prior-turn items into one logging call alongside his actual
 * request, producing entries timestamped 7-9 PM when his local time
 * was 5:56 PM. The prompt fix should prevent recurrence, but the
 * already-logged phantoms need cleanup.
 *
 * This script does NOT delete anything. It scans the last 24h of
 * FoodEntries and prints likely-phantom groups so the user can
 * review and decide what to keep / swipe-delete. Heuristics:
 *
 *   1. Future-timestamped (DateTime > now). The AI invents these
 *      when it fabricates a time.
 *   2. Bursty bulk-save clusters: 3+ entries created within a
 *      60-second window via save_food_entries (CreatedAt clusters).
 *   3. Near-duplicate titles within a 4-hour window with identical
 *      kcal — almost certainly double-logs.
 *
 * Run: node --env-file=.env.local scripts/find-phantom-entries.mjs
 */

const BASE = (process.env.NOCODB_BASE_URL ?? '').replace(/\/$/, '')
const TOKEN = process.env.NOCODB_API_TOKEN
const TABLE = process.env.NOCODB_TABLEID_FOODENTRIES

if (!BASE || !TOKEN || !TABLE) {
  console.error('[find-phantoms] missing env. Need NOCODB_BASE_URL, NOCODB_API_TOKEN, NOCODB_TABLEID_FOODENTRIES.')
  process.exit(1)
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'xc-token': TOKEN } })
  if (!res.ok) throw new Error(`${res.status}: ${(await res.text()).slice(0, 300)}`)
  return res.json()
}

function parseDt(s) {
  if (!s) return null
  // NocoDB returns "YYYY-MM-DD HH:mm:ss+00:00" — convert to ISO for Date.
  const iso = s.includes('T') ? s : s.replace(' ', 'T')
  const d = new Date(iso)
  return isNaN(d.getTime()) ? null : d
}

function pad(n) {
  return String(n).padStart(2, '0')
}

function shortDt(d) {
  if (!d) return '???'
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function main() {
  console.log('[find-phantoms] fetching last 24h of FoodEntries…')
  // Fetch a generous window — last 7 days — to catch anything weird.
  const result = await fetchJson(`${BASE}/api/v2/tables/${TABLE}/records?sort=-CreatedAt&limit=200`)
  const rows = result.list ?? []
  const now = new Date()
  const cutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)

  const recent = rows
    .map((r) => ({
      Id: r.Id,
      Title: r.Title ?? r.Description?.slice(0, 60) ?? '(no title)',
      DateTime: parseDt(r.DateTime),
      CreatedAt: parseDt(r.CreatedAt),
      Meal: r.Meal,
      Calories: r.Calories ?? 0,
    }))
    .filter((r) => r.CreatedAt && r.CreatedAt > cutoff)

  console.log(`[find-phantoms] ${recent.length} entries in last 7 days. now=${shortDt(now)}.\n`)

  // (1) Future-timestamped entries
  const futureRows = recent.filter((r) => r.DateTime && r.DateTime > now)
  if (futureRows.length) {
    console.log('=== FUTURE-TIMESTAMPED (AI invented a time) ===')
    for (const r of futureRows) {
      console.log(
        `  Id=${r.Id}  DateTime=${shortDt(r.DateTime)}  Meal=${r.Meal}  ${Math.round(r.Calories)}kcal  ${r.Title}`,
      )
    }
    console.log('')
  }

  // (2) Bulk-save clusters: 3+ rows with CreatedAt within a 60s window
  const sortedByCreated = [...recent].sort((a, b) => a.CreatedAt.getTime() - b.CreatedAt.getTime())
  const clusters = []
  let current = [sortedByCreated[0]].filter(Boolean)
  for (let i = 1; i < sortedByCreated.length; i++) {
    const r = sortedByCreated[i]
    const last = current[current.length - 1]
    if (r.CreatedAt.getTime() - last.CreatedAt.getTime() < 60_000) {
      current.push(r)
    } else {
      if (current.length >= 3) clusters.push(current)
      current = [r]
    }
  }
  if (current.length >= 3) clusters.push(current)
  if (clusters.length) {
    console.log('=== BULK-SAVE CLUSTERS (3+ entries written within 60s) ===')
    for (const cluster of clusters) {
      console.log(`  cluster of ${cluster.length} at ${shortDt(cluster[0].CreatedAt)}:`)
      for (const r of cluster) {
        console.log(
          `    Id=${r.Id}  DateTime=${shortDt(r.DateTime)}  Meal=${r.Meal}  ${Math.round(r.Calories)}kcal  ${r.Title}`,
        )
      }
    }
    console.log('')
  }

  // (3) Near-duplicate titles within a 4h window with identical kcal
  const dupes = []
  for (let i = 0; i < recent.length; i++) {
    for (let j = i + 1; j < recent.length; j++) {
      const a = recent[i], b = recent[j]
      if (!a.DateTime || !b.DateTime) continue
      const sameKcal = Math.round(a.Calories) === Math.round(b.Calories)
      const sameTitleNorm = a.Title.toLowerCase().trim() === b.Title.toLowerCase().trim()
      const dtGap = Math.abs(a.DateTime.getTime() - b.DateTime.getTime())
      if (sameKcal && sameTitleNorm && dtGap < 4 * 60 * 60 * 1000) {
        dupes.push([a, b])
      }
    }
  }
  if (dupes.length) {
    console.log('=== NEAR-DUPLICATE TITLES (same title + same kcal within 4h) ===')
    for (const [a, b] of dupes) {
      console.log(
        `  pair: Id=${a.Id} (${shortDt(a.DateTime)}) ↔ Id=${b.Id} (${shortDt(b.DateTime)})  →  ${a.Title} @ ${Math.round(a.Calories)}kcal`,
      )
    }
    console.log('')
  }

  if (!futureRows.length && !clusters.length && !dupes.length) {
    console.log('[find-phantoms] nothing suspicious found. Diary is clean.')
  } else {
    console.log('Review the entries above in the Diary tab and swipe-delete any that don\'t belong.')
    console.log('Nothing was deleted automatically.')
  }
}

main().catch((err) => {
  console.error('[find-phantoms] failed:', err.message ?? err)
  process.exit(2)
})
