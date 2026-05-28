#!/usr/bin/env node
/**
 * Phase A of devnote #120 (multi-user migration).
 *
 * Pre-creates Joe's auth.users row via the Supabase GoTrue Admin API
 * so that when Phase B backfills user_id on every existing row, we
 * already have his UUID to use. Joe later signs in via magic link
 * and Supabase recognises the pre-existing user.
 *
 *  - Idempotent: re-running finds the existing row and emits the
 *    same UUID, never duplicates.
 *  - Probes the GoTrue /settings endpoint first to confirm auth is
 *    actually enabled on the project.
 *  - Writes the resulting UUID to data/joe-uid.txt so Phase B's
 *    backfill (a separate script, runs later) can read it without
 *    a round-trip.
 *  - Never logs the service role key. Logs the UUID — that's
 *    publicly visible in JWT claims anyway.
 *
 * Usage:
 *   node scripts/migrations/phase-a-create-joe-user.mjs
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..')

const envPath = resolve(REPO_ROOT, '.env.local')
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

const SUPABASE_URL = process.env.SUPABASE_URL
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY')
  process.exit(1)
}

const TARGET_EMAIL = 'jpc.foh@gmail.com'

const adminHeaders = {
  apikey: SERVICE_ROLE,
  Authorization: `Bearer ${SERVICE_ROLE}`,
  'Content-Type': 'application/json',
}

/* -------- 1. Probe auth settings -------- */

const settingsRes = await fetch(`${SUPABASE_URL}/auth/v1/settings`, {
  headers: { apikey: SERVICE_ROLE },
})
if (!settingsRes.ok) {
  console.error(`auth /settings probe failed: ${settingsRes.status}`)
  console.error('Auth may not be enabled on this Supabase project. Enable Authentication → Providers → Email in the dashboard, then re-run.')
  process.exit(1)
}
const settings = await settingsRes.json()
console.log('Auth settings probe:')
console.log(`  external.email     = ${settings?.external?.email}`)
console.log(`  mailer_autoconfirm = ${settings?.mailer_autoconfirm}`)
console.log(`  disable_signup     = ${settings?.disable_signup}`)
if (settings?.external?.email !== true) {
  console.error('Email provider is NOT enabled on this project.')
  console.error('Enable in Supabase dashboard: Authentication → Providers → Email → toggle Enable. Magic-link signup is on by default once that flips.')
  process.exit(1)
}

/* -------- 2. Check whether Joe's user already exists -------- */

async function findUserByEmail(email) {
  // Admin API: GET /auth/v1/admin/users?email=... is NOT supported on
  // all GoTrue versions. The portable path is to page through users.
  // For a brand-new project with at most a couple of seed users this
  // is cheap (typically zero results until we run this script).
  let page = 1
  while (true) {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users?page=${page}&per_page=200`, {
      headers: adminHeaders,
    })
    if (!res.ok) {
      const body = await res.text()
      throw new Error(`admin/users page ${page} failed: ${res.status} ${body.slice(0, 200)}`)
    }
    const body = await res.json()
    const users = body?.users ?? []
    for (const u of users) {
      if (typeof u.email === 'string' && u.email.toLowerCase() === email.toLowerCase()) {
        return u
      }
    }
    if (users.length < 200) return null
    page += 1
    if (page > 50) {
      throw new Error('exceeded 50 admin/users pages — refusing to loop forever')
    }
  }
}

const existing = await findUserByEmail(TARGET_EMAIL)
let uid
if (existing) {
  console.log(`User already exists: ${existing.id} (${existing.email}) — idempotent re-run, not re-creating.`)
  uid = existing.id
} else {
  /* -------- 3. Create Joe's user -------- */
  const createRes = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({
      email: TARGET_EMAIL,
      email_confirm: true,
      user_metadata: { display_name: 'Joe Caulfield', seeded_by: 'phase-a-create-joe-user.mjs' },
    }),
  })
  if (!createRes.ok) {
    const body = await createRes.text()
    console.error(`Create user failed: ${createRes.status}`)
    console.error(body.slice(0, 500))
    process.exit(1)
  }
  const created = await createRes.json()
  uid = created?.id
  if (typeof uid !== 'string') {
    console.error('Created user but no id returned. Full body:', JSON.stringify(created, null, 2))
    process.exit(1)
  }
  console.log(`Created user: ${uid} (${TARGET_EMAIL})`)
}

/* -------- 4. Persist the UUID for Phase B -------- */

const outPath = resolve(REPO_ROOT, 'data', 'joe-uid.txt')
writeFileSync(outPath, uid + '\n')
console.log(`UUID written to data/joe-uid.txt`)

/* -------- 5. Smoke: read it back via admin so we're sure -------- */

const verifyRes = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${uid}`, { headers: adminHeaders })
if (!verifyRes.ok) {
  console.error(`Verify GET failed: ${verifyRes.status}`)
  process.exit(1)
}
const verify = await verifyRes.json()
console.log(`Verified: id=${verify.id} email=${verify.email} confirmed=${verify.email_confirmed_at ?? '(pending)'}`)
console.log()
console.log('Phase A complete.')
console.log(`Joe UUID: ${uid}`)
