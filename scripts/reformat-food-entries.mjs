// One-shot reformatter for FoodEntries.Title (AP Title Case) and
// FoodEntries.Description (light markdown). Devnote #48.
//
// Strategy:
//  - Title is reformatted in JS via a heuristic AP-style title caser —
//    cheap and deterministic; LLM round-trip would just be expensive
//    table-stakes capitalization.
//  - Description is reformatted via OpenRouter (same client config the
//    chat uses). Heuristic markdown reformatting on natural-language
//    prose tends to over- or under-format; the LLM picks where to bold,
//    when a bullet list helps, and when a single sentence is the right
//    answer.
//
// Idempotency:
//  - A row is skipped if (a) its Title is already in title case AND
//    (b) its Description contains any markdown indicator (`*`, `_`,
//    a bullet `-` at line start, or `#`). That second predicate is
//    intentionally loose — false-positives just mean we skip a row that
//    might already look fine, which is the safe failure mode.
//
// Usage:
//   node --env-file=.env.local scripts/reformat-food-entries.mjs --dry-run
//   node --env-file=.env.local scripts/reformat-food-entries.mjs
//   node --env-file=.env.local scripts/reformat-food-entries.mjs --force
//
// `--force` regenerates even rows that look already-formatted.
// `--limit=N` caps the number of rows touched (handy on first run).

const baseUrl = process.env.NOCODB_BASE_URL?.replace(/\/$/, '')
const token = process.env.NOCODB_API_TOKEN
const tableId = process.env.NOCODB_TABLEID_FOODENTRIES
const orKey = process.env.OPENROUTER_API_KEY

if (!baseUrl || !token || !tableId) {
  console.error('Missing NOCODB_BASE_URL / NOCODB_API_TOKEN / NOCODB_TABLEID_FOODENTRIES in .env.local')
  process.exit(1)
}
if (!orKey) {
  console.error('Missing OPENROUTER_API_KEY in .env.local — needed for the description reformat step.')
  process.exit(1)
}

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const force = args.includes('--force')
const limitArg = args.find((a) => a.startsWith('--limit='))?.split('=')[1]
const limit = limitArg ? parseInt(limitArg, 10) : Infinity
const model = process.env.REFORMAT_MODEL ?? 'anthropic/claude-haiku-4.5'

const headers = { 'xc-token': token, 'content-type': 'application/json' }

// ───── Title Case ──────────────────────────────────────────────────────
const LOWER = new Set([
  'a', 'an', 'the',
  'and', 'as', 'but', 'or', 'nor', 'so', 'yet',
  'at', 'by', 'for', 'in', 'of', 'on', 'per', 'to', 'up', 'via', 'with',
  'from', 'into', 'onto', 'over', 'than',
])

function toTitleCase(input) {
  if (!input) return input
  const tokens = []
  const re = /(\([^)]*\))|(\s+)|([^\s()]+)/g
  let m
  while ((m = re.exec(input)) !== null) tokens.push(m[0])
  const wordIdx = tokens
    .map((t, i) => (/^\s+$|^\(/.test(t) ? -1 : i))
    .filter((i) => i >= 0)
  const first = wordIdx[0]
  const last = wordIdx[wordIdx.length - 1]
  return tokens
    .map((tok, i) => {
      if (/^\s+$/.test(tok)) return tok
      if (/^\(/.test(tok)) return tok
      const lower = tok.toLowerCase()
      const hasInternalUpper = /[A-Z]/.test(tok.slice(1))
      if (hasInternalUpper) return tok
      const isFirstOrLast = i === first || i === last
      if (!isFirstOrLast && LOWER.has(lower)) return lower
      const firstLetter = tok.search(/[a-zA-Z]/)
      if (firstLetter < 0) return tok
      return tok.slice(0, firstLetter) + tok[firstLetter].toUpperCase() + tok.slice(firstLetter + 1).toLowerCase()
    })
    .join('')
}

function looksTitleCased(s) {
  if (!s) return false
  const titled = toTitleCase(s)
  return titled === s.trim()
}

function hasMarkdownish(s) {
  if (!s) return false
  return /(\*\*|__|^\s*-\s|^\s*#|^\s*\* |\*[^\s*][^*]*\*|_[^\s_][^_]*_)/m.test(s)
}

// ───── OpenRouter description reformatter ────────────────────────────
const REFORMAT_SYSTEM = `You reformat short food-entry descriptions into LIGHT markdown for a calorie-tracker UI.
Rules:
- One sentence stays one sentence. Don't pad with new content.
- Bold the dish name once, near the start.
- Bold proportions or specifics that meaningfully affect calories ("**~3 tbsp** dressing", "**regular size**", "**~5 oz** chicken").
- For multi-component dishes (burrito with multiple fillings; a plate with sides) use a short bulleted list of components AFTER the lead sentence. Don't bullet-list a 4-word entry.
- Preserve any parenthetical foreign-language clarifier verbatim, italicized: *(Burrito de Pollo)*.
- DO NOT add ingredients or quantities that aren't already in the source. DO NOT change calorie/macro estimates.
- Output ONLY the reformatted markdown. No commentary, no quotes, no preamble.`

async function reformatDescription(desc) {
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${orKey}`,
      'content-type': 'application/json',
      // ASCII-only — fetch headers must be ISO-8859-1; an em-dash here
      // throws "character ... 8212 ... greater than 255".
      'X-Title': 'Calorie Tracker - reformat backfill',
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 400,
      messages: [
        { role: 'system', content: REFORMAT_SYSTEM },
        { role: 'user', content: desc },
      ],
    }),
  })
  if (!res.ok) {
    throw new Error(`OpenRouter ${res.status}: ${(await res.text()).slice(0, 300)}`)
  }
  const json = await res.json()
  const out = json.choices?.[0]?.message?.content
  if (typeof out !== 'string' || !out.trim()) {
    throw new Error('OpenRouter returned no content')
  }
  return out.trim()
}

// ───── NocoDB I/O ────────────────────────────────────────────────────
async function fetchAllEntries() {
  const all = []
  let offset = 0
  const pageLimit = 200
  while (true) {
    const url = `${baseUrl}/api/v2/tables/${tableId}/records?limit=${pageLimit}&offset=${offset}&sort=Id`
    const res = await fetch(url, { headers })
    if (!res.ok) throw new Error(`list ${res.status}: ${await res.text()}`)
    const json = await res.json()
    const list = json.list ?? []
    all.push(...list)
    if (json.pageInfo?.isLastPage || list.length === 0 || list.length < pageLimit) break
    offset += pageLimit
  }
  return all
}

async function patchRow(id, patch) {
  const res = await fetch(`${baseUrl}/api/v2/tables/${tableId}/records`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ Id: id, ...patch }),
  })
  if (!res.ok) throw new Error(`patch ${id}: ${res.status} — ${(await res.text()).slice(0, 300)}`)
}

// ───── Main ──────────────────────────────────────────────────────────
const rows = await fetchAllEntries()
console.log(`Loaded ${rows.length} FoodEntries.`)

const candidates = rows.filter((r) => {
  if (force) return true
  const titleNeeds = !looksTitleCased(r.Title ?? '')
  const descNeeds = !hasMarkdownish(r.Description ?? '')
  return titleNeeds || descNeeds
})

console.log(
  `${candidates.length} row${candidates.length === 1 ? '' : 's'} ${force ? 'will be regenerated' : 'need reformatting'}.`,
)

if (candidates.length === 0) {
  console.log('Nothing to do.')
  process.exit(0)
}

let touched = 0
let skipped = 0
let failed = 0
const failures = []

for (const r of candidates) {
  if (touched >= limit) break
  const oldTitle = (r.Title ?? '').toString()
  const oldDesc = (r.Description ?? '').toString()
  const newTitle = toTitleCase(oldTitle || '')
  let newDesc = oldDesc
  if (oldDesc && (force || !hasMarkdownish(oldDesc))) {
    try {
      newDesc = await reformatDescription(oldDesc)
    } catch (err) {
      console.error(`  ✗ #${r.Id} (description LLM): ${err.message ?? err}`)
      failed++
      failures.push({ id: r.Id, error: String(err.message ?? err) })
      continue
    }
  }
  const titleChanged = newTitle && newTitle !== oldTitle
  const descChanged = newDesc !== oldDesc
  if (!titleChanged && !descChanged) {
    skipped++
    continue
  }
  const patch = {}
  if (titleChanged) patch.Title = newTitle
  if (descChanged) patch.Description = newDesc
  if (dryRun) {
    console.log(`  [dry] #${r.Id}`)
    if (titleChanged) console.log(`    Title:  "${oldTitle}" → "${newTitle}"`)
    if (descChanged) {
      const oneLine = (s) => s.replace(/\s+/g, ' ').slice(0, 100)
      console.log(`    Desc:   "${oneLine(oldDesc)}"`)
      console.log(`    →       "${oneLine(newDesc)}"`)
    }
    touched++
    continue
  }
  try {
    await patchRow(r.Id, patch)
    console.log(`  ✓ #${r.Id} → "${patch.Title ?? oldTitle}"`)
    touched++
  } catch (err) {
    console.error(`  ✗ #${r.Id} (patch): ${err.message ?? err}`)
    failed++
    failures.push({ id: r.Id, error: String(err.message ?? err) })
  }
}

console.log(`\nDone. ${touched} reformatted, ${skipped} no-op, ${failed} failed.`)
if (failures.length) {
  console.error('Failures:', failures)
  process.exit(1)
}
