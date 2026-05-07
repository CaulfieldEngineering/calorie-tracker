// One-shot backfill for the `Title` column on FoodEntries.
//
// Why: the Title column was added late (devnote #29). Existing rows have a
// Description but no Title, so the diary list view falls back to truncating
// the Description at runtime — which works but isn't pretty. This script
// derives a clean Title once and persists it.
//
// Generation strategy: pure heuristic, no AI. The Description for each
// entry is already a concise, AI-written phrase like "Chick-fil-A
// egg-and-cheese muffin meal with hash browns" — there's nothing for an
// LLM summarizer to add that beats taking the first ~5 words. Reasoning:
//   1. Strip leading "Skipped: " markers and parenthetical clarifiers.
//   2. Take the first sentence (split on . ? !).
//   3. If still > 50 chars, truncate at a word boundary at <= 50.
//   4. Ellipsize ONLY if we hit the character cap mid-phrase.
// We document this here so a future maintainer who wonders "why didn't
// you call OpenRouter for this?" sees the trade-off explicitly.
//
// Usage:
//   node --env-file=.env.local scripts/backfill-food-entry-titles.mjs --dry-run
//   node --env-file=.env.local scripts/backfill-food-entry-titles.mjs
//
// Idempotent: rows with a non-empty Title are skipped, so re-running is
// safe. Pass --force to regenerate Titles even when one exists (not
// something you usually want).

const baseUrl = process.env.NOCODB_BASE_URL?.replace(/\/$/, '')
const token = process.env.NOCODB_API_TOKEN
const tableId = process.env.NOCODB_TABLEID_FOODENTRIES

if (!baseUrl || !token || !tableId) {
  console.error(
    'Missing NOCODB_BASE_URL / NOCODB_API_TOKEN / NOCODB_TABLEID_FOODENTRIES in .env.local',
  )
  process.exit(1)
}

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const force = args.includes('--force')
const TITLE_MAX = 50

const headers = { 'xc-token': token, 'content-type': 'application/json' }

function deriveTitle(description) {
  if (!description) return 'Untitled'
  let s = String(description).trim()
  // Strip "Skipped: " prefix so the title doesn't bury the food.
  const skipped = /^Skipped:\s*/i.test(s)
  s = s.replace(/^Skipped:\s*/i, '')
  if (!s) return skipped ? 'Skipped' : 'Untitled'
  // The AI's Description field usually opens with the dish name and then
  // appends qualifiers separated by commas, parentheses or em-dashes. Take
  // everything up to the FIRST of those breakers — this consistently
  // produces a clean 2–6 word title (the alternative, "first sentence",
  // doesn't help because Descriptions rarely contain a period).
  const breakers = /[,()\-—–]|(?:\.\s)|(?:\?\s)|(?:!\s)/
  const m = breakers.exec(s)
  let candidate = (m ? s.slice(0, m.index) : s).trim()
  // Strip a trailing "with"/"and"/"of" left dangling by the cut.
  candidate = candidate.replace(/\b(with|and|of|in|on)$/i, '').trim()
  if (!candidate) candidate = s
  if (candidate.length > TITLE_MAX) {
    const head = candidate.slice(0, TITLE_MAX)
    const lastSpace = head.lastIndexOf(' ')
    candidate = (lastSpace > 20 ? head.slice(0, lastSpace) : head) + '…'
  }
  return skipped ? `Skipped: ${candidate}` : candidate
}

async function fetchAllEntries() {
  // NocoDB pageSize default is 25. Page through everything.
  const all = []
  let offset = 0
  const limit = 200
  while (true) {
    const url = `${baseUrl}/api/v2/tables/${tableId}/records?limit=${limit}&offset=${offset}&sort=Id`
    const res = await fetch(url, { headers })
    if (!res.ok) {
      throw new Error(`list ${res.status}: ${await res.text()}`)
    }
    const json = await res.json()
    const list = json.list ?? []
    all.push(...list)
    if (json.pageInfo?.isLastPage || list.length === 0 || list.length < limit) break
    offset += limit
  }
  return all
}

async function patchTitle(id, title) {
  const url = `${baseUrl}/api/v2/tables/${tableId}/records`
  const res = await fetch(url, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ Id: id, Title: title }),
  })
  if (!res.ok) {
    throw new Error(`patch ${id}: ${res.status} — ${await res.text()}`)
  }
}

const rows = await fetchAllEntries()
console.log(`Loaded ${rows.length} FoodEntries.`)

const candidates = rows.filter((r) => {
  const existing = (r.Title ?? '').toString().trim()
  if (existing && !force) return false
  const desc = (r.Description ?? '').toString().trim()
  return Boolean(desc)
})

console.log(
  `${candidates.length} row${candidates.length === 1 ? '' : 's'} ${force ? 'will be regenerated' : 'are missing a Title'}.`,
)

if (candidates.length === 0) {
  console.log('Nothing to do.')
  process.exit(0)
}

let ok = 0
let failed = 0
const failures = []

for (const r of candidates) {
  const title = deriveTitle(r.Description)
  if (dryRun) {
    console.log(`  [dry] #${r.Id} -> "${title}"  (was: "${(r.Description ?? '').slice(0, 60)}")`)
    ok++
    continue
  }
  try {
    await patchTitle(r.Id, title)
    console.log(`  ✓ #${r.Id} -> "${title}"`)
    ok++
  } catch (err) {
    console.error(`  ✗ #${r.Id}: ${err.message ?? err}`)
    failed++
    failures.push({ id: r.Id, error: err.message ?? String(err) })
  }
}

console.log(`\nDone. ${ok} ok, ${failed} failed.`)
if (failures.length) {
  console.error('Failures:', failures)
  process.exit(1)
}
