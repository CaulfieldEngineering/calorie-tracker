// One-shot bootstrapper: creates the FoodEntries table and all columns in
// a NocoDB base via the metadata API. Idempotent within a base — if a table
// or column already exists, it is skipped.
//
// Usage:
//   1) Put NOCODB_BASE_URL and NOCODB_API_TOKEN in .env.local
//   2) `npm run setup:nocodb`              -> lists your bases
//   3) `npm run setup:nocodb -- --base=<id>` -> creates the table

const baseUrl = process.env.NOCODB_BASE_URL?.replace(/\/$/, '')
const token = process.env.NOCODB_API_TOKEN

if (!baseUrl || !token) {
  console.error('Missing NOCODB_BASE_URL or NOCODB_API_TOKEN in .env.local')
  process.exit(1)
}

const headers = { 'xc-token': token, 'content-type': 'application/json' }
const TABLE_NAME = 'FoodEntries'

const COLUMNS = [
  { column_name: 'Description', title: 'Description', uidt: 'LongText', pv: true },
  { column_name: 'Date', title: 'Date', uidt: 'Date' },
  { column_name: 'Time', title: 'Time', uidt: 'Time' },
  {
    column_name: 'Meal',
    title: 'Meal',
    uidt: 'SingleSelect',
    dtxp: "'Breakfast','Lunch','Dinner','Snack','Drink'",
  },
  { column_name: 'Calories', title: 'Calories', uidt: 'Number' },
  { column_name: 'Protein_g', title: 'Protein_g', uidt: 'Number' },
  { column_name: 'Carbs_g', title: 'Carbs_g', uidt: 'Number' },
  { column_name: 'Fat_g', title: 'Fat_g', uidt: 'Number' },
  {
    column_name: 'AI_Confidence',
    title: 'AI_Confidence',
    uidt: 'SingleSelect',
    dtxp: "'low','medium','high'",
  },
  { column_name: 'Photos', title: 'Photos', uidt: 'Attachment' },
]

async function api(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`${method} ${path} -> ${res.status}\n${text}`)
  }
  return text ? JSON.parse(text) : null
}

async function listBases() {
  const res = await api('GET', '/api/v2/meta/bases/')
  return res.list ?? []
}

async function listTables(baseId) {
  const res = await api('GET', `/api/v2/meta/bases/${baseId}/tables`)
  return res.list ?? []
}

async function getTable(tableId) {
  return api('GET', `/api/v2/meta/tables/${tableId}`)
}

async function createTable(baseId) {
  return api('POST', `/api/v2/meta/bases/${baseId}/tables`, {
    table_name: TABLE_NAME,
    title: TABLE_NAME,
    columns: [
      // Seed with the primary-value column. Other columns are added below
      // one-by-one so any failure is visible.
      { column_name: 'Description', title: 'Description', uidt: 'LongText', pv: true },
    ],
  })
}

async function addColumn(tableId, col) {
  return api('POST', `/api/v2/meta/tables/${tableId}/columns`, col)
}

const args = process.argv.slice(2)
const baseArg = args.find((a) => a.startsWith('--base='))?.split('=')[1]

try {
  if (!baseArg) {
    const bases = await listBases()
    if (!bases.length) {
      console.log('No bases found in this workspace. Create one in NocoDB first.')
      process.exit(0)
    }
    console.log('Bases in your workspace:\n')
    for (const b of bases) {
      console.log(`  ${b.id}   ${b.title}`)
    }
    console.log('\nRun again with: npm run setup:nocodb -- --base=<id>')
    process.exit(0)
  }

  console.log(`Looking for "${TABLE_NAME}" in base ${baseArg}…`)
  const existing = (await listTables(baseArg)).find((t) => t.title === TABLE_NAME)

  let table
  if (existing) {
    console.log(`Table exists (id ${existing.id}). Will add any missing columns.`)
    table = await getTable(existing.id)
  } else {
    console.log('Creating table…')
    const created = await createTable(baseArg)
    table = await getTable(created.id)
    console.log(`Created table id ${table.id}.`)
  }

  const have = new Set((table.columns ?? []).map((c) => c.title))

  for (const col of COLUMNS) {
    if (have.has(col.title)) {
      console.log(`  - ${col.title}: already present, skipping`)
      continue
    }
    console.log(`  + ${col.title} (${col.uidt})…`)
    await addColumn(table.id, col)
  }

  console.log('\nDone.')
  console.log(`\nAdd these to .env.local AND to Vercel env vars:`)
  console.log(`  NOCODB_TABLE_ID=${table.id}`)
} catch (err) {
  console.error('\nFailed:', err.message ?? err)
  process.exit(1)
}
