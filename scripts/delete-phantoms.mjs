#!/usr/bin/env node
/**
 * One-shot cleanup of the phantom FoodEntries that the AI created on
 * 2026-05-17 (devnote #88).
 *
 * Joe sent ONE message about Hawaiian Chicken meatballs; the AI
 * bundled prior-turn items into save_food_entries and stamped them
 * with yesterday's evening times. The find-phantoms scan
 * (npm run find:phantoms) surfaced 10 phantom rows plus 1 legit
 * row (the meatballs) with a wrong DateTime.
 *
 * This script:
 *   1. DELETEs each id in PHANTOM_IDS (10 rows).
 *   2. UPDATEs MEATBALL_FIX_ID's DateTime to a corrected value.
 *
 * Modes:
 *   --dry-run    (default) — prints the planned actions, does not write.
 *   --confirm    — actually executes the deletes/updates.
 *
 * Joe runs: npm run delete:phantoms              # dry-run, review
 *           npm run delete:phantoms -- --confirm # execute
 *
 * Hard-coded ids match the audit output. If those change between
 * audit and run, rerun npm run find:phantoms first and edit this
 * file with the new ids.
 */

const PHANTOM_IDS = [21, 22, 25, 26, 27, 28, 30, 31, 32, 33]

/** The legit meatball entry that got logged with yesterday 21:00 instead of today ~17:55. */
const MEATBALL_FIX = {
  id: 34,
  // Joe's "current local" at send time was ~17:55 on 2026-05-17.
  // Stored as UTC; the chat client's clientNow handling means the
  // canonical wall-time the row should reflect is local 17:55-ish.
  // NocoDB DateTime column accepts ISO; offset baked in to keep
  // the diary's local-day filter happy.
  newDateTime: '2026-05-17 17:55:00+00:00',
}

const BASE = (process.env.NOCODB_BASE_URL ?? '').replace(/\/$/, '')
const TOKEN = process.env.NOCODB_API_TOKEN
const TABLE = process.env.NOCODB_TABLEID_FOODENTRIES

if (!BASE || !TOKEN || !TABLE) {
  console.error(
    '[delete-phantoms] missing env. Need NOCODB_BASE_URL, NOCODB_API_TOKEN, NOCODB_TABLEID_FOODENTRIES.',
  )
  process.exit(1)
}

const args = new Set(process.argv.slice(2))
const dryRun = !args.has('--confirm')

async function nocoFetch(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { ...(init.headers ?? {}), 'xc-token': TOKEN, 'content-type': 'application/json' },
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${url} -> ${res.status}: ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : null
}

function shortRow(row) {
  return `Id=${row.Id}  ${row.DateTime}  ${row.Meal}  ${Math.round(row.Calories ?? 0)}kcal  ${row.Title ?? row.Description?.slice(0, 50) ?? '(no title)'}`
}

async function fetchOne(id) {
  const json = await nocoFetch(`${BASE}/api/v2/tables/${TABLE}/records?where=(Id,eq,${id})&limit=1`)
  return (json.list ?? [])[0] ?? null
}

async function main() {
  console.log(`[delete-phantoms] mode = ${dryRun ? 'DRY-RUN (no writes)' : 'CONFIRM (will execute)'}`)
  console.log()

  // Preview: fetch each row so the user sees what would be touched.
  console.log('=== Rows to DELETE ===')
  for (const id of PHANTOM_IDS) {
    const row = await fetchOne(id)
    if (!row) {
      console.log(`  Id=${id}  (already gone — skipping)`)
      continue
    }
    console.log(`  ${shortRow(row)}`)
  }
  console.log()

  console.log('=== Row to UPDATE (DateTime fix) ===')
  const meatballRow = await fetchOne(MEATBALL_FIX.id)
  if (meatballRow) {
    console.log(`  BEFORE: ${shortRow(meatballRow)}`)
    console.log(`  AFTER:  Id=${MEATBALL_FIX.id}  DateTime=${MEATBALL_FIX.newDateTime}  (other fields unchanged)`)
  } else {
    console.log(`  Id=${MEATBALL_FIX.id}  (not found — skipping update)`)
  }
  console.log()

  if (dryRun) {
    console.log('Dry-run only. Re-run with --confirm to execute.')
    return
  }

  console.log('=== Executing DELETEs ===')
  for (const id of PHANTOM_IDS) {
    try {
      await nocoFetch(`${BASE}/api/v2/tables/${TABLE}/records`, {
        method: 'DELETE',
        body: JSON.stringify({ Id: id }),
      })
      console.log(`  deleted Id=${id}`)
    } catch (err) {
      console.warn(`  failed Id=${id}: ${err.message ?? err}`)
    }
    // Pace 350ms — same rhythm as the bulk-delete tool, friendly to
    // NocoDB's per-IP throttler.
    await new Promise((r) => setTimeout(r, 350))
  }

  if (meatballRow) {
    console.log()
    console.log('=== Executing UPDATE ===')
    try {
      await nocoFetch(`${BASE}/api/v2/tables/${TABLE}/records`, {
        method: 'PATCH',
        body: JSON.stringify({ Id: MEATBALL_FIX.id, DateTime: MEATBALL_FIX.newDateTime }),
      })
      console.log(`  updated Id=${MEATBALL_FIX.id} DateTime → ${MEATBALL_FIX.newDateTime}`)
    } catch (err) {
      console.warn(`  update failed Id=${MEATBALL_FIX.id}: ${err.message ?? err}`)
    }
  }

  console.log()
  console.log('[delete-phantoms] done.')
}

main().catch((err) => {
  console.error('[delete-phantoms] failed:', err.message ?? err)
  process.exit(2)
})
