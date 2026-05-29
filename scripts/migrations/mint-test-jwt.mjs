#!/usr/bin/env node
/**
 * Phase D test helper — mint a short-lived user JWT for hitting
 * /api/* in user-scoped mode before Phase E ships the login UI.
 *
 * Requires TWO env vars not in the default .env.local:
 *
 *   SUPABASE_JWT_SECRET — grab from Supabase dashboard:
 *       Project Settings → API → JWT Settings → JWT Secret
 *       (NOT the service_role key — the underlying signing secret)
 *
 *   SUPABASE_ANON_KEY   — public anon key, same dashboard:
 *       Project Settings → API → Project API keys → anon / public
 *       (safe to expose to the client; this script doesn't use it
 *       to mint, but the chat handler will need it set in Vercel
 *       env so getAuthHeadersFromRequest can switch to JWT mode.)
 *
 * Usage:
 *   node scripts/migrations/mint-test-jwt.mjs                # uses data/joe-uid.txt
 *   node scripts/migrations/mint-test-jwt.mjs <uuid>         # any other UUID
 *
 * Prints the signed JWT to stdout — pipe into curl / a test runner.
 */
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHmac } from 'node:crypto'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..')

const envPath = resolve(REPO_ROOT, '.env.local')
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

const SECRET = process.env.SUPABASE_JWT_SECRET
if (!SECRET) {
  console.error('SUPABASE_JWT_SECRET not set in env.')
  console.error('Get it from: Supabase dashboard → Project Settings → API → JWT Settings → JWT Secret')
  console.error('Then re-run with the secret in env / .env.local.')
  process.exit(1)
}

const sub = process.argv[2]?.trim() || readFileSync(resolve(REPO_ROOT, 'data', 'joe-uid.txt'), 'utf8').trim()
if (!/^[0-9a-f-]{36}$/i.test(sub)) {
  console.error(`Invalid sub UUID: ${sub}`)
  process.exit(1)
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
}

const header = { alg: 'HS256', typ: 'JWT' }
const now = Math.floor(Date.now() / 1000)
const payload = {
  sub,
  role: 'authenticated',
  aud: 'authenticated',
  iss: 'supabase',
  iat: now,
  exp: now + 3600,
}

const headerB64 = b64url(JSON.stringify(header))
const payloadB64 = b64url(JSON.stringify(payload))
const sig = createHmac('sha256', SECRET).update(`${headerB64}.${payloadB64}`).digest()
const sigB64 = b64url(sig)

const jwt = `${headerB64}.${payloadB64}.${sigB64}`
process.stdout.write(jwt)
process.stdout.write('\n')
