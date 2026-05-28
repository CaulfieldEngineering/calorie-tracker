#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
for (const raw of readFileSync(join(__dirname, '..', '.env.local'), 'utf8').split('\n')) {
  const line = raw.trim()
  if (!line || line.startsWith('#')) continue
  const eq = line.indexOf('=')
  if (eq < 0) continue
  const k = line.slice(0, eq).trim()
  let v = line.slice(eq + 1).trim()
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
  if (!(k in process.env)) process.env[k] = v
}

const URL = process.env.SUPABASE_URL?.replace(/\/$/, '')
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const auth = { apikey: KEY, authorization: `Bearer ${KEY}` }

const tables = ['FoodEntries', 'ChatHistory', 'DevNotes', 'Meals']
for (const t of tables) {
  const res = await fetch(`${URL}/rest/v1/${t}?limit=1`, { headers: auth })
  const text = await res.text()
  console.log(`${t.padEnd(12)} ${res.status}  ${text.slice(0, 120)}`)
}

// Storage bucket check
const buckets = await fetch(`${URL}/storage/v1/bucket`, { headers: auth })
console.log(`\nbuckets: ${buckets.status}  ${(await buckets.text()).slice(0, 200)}`)
