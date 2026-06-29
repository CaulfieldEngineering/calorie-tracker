# Whoop OAuth — one-time setup (Joe's side)

Goal: connect Calorie Tracker to your Whoop account so your Whoop calorie burn
flows into the Energy Balance card. CT talks to the Whoop API **server-to-server**
(via Vercel functions) — Whoop data does **not** go through Apple Health.

Architecture: Whoop cycles → `EnergyDaily` rows tagged `source = 'whoop'`. The
card's "Out" prefers Whoop when present (it's a 24h HRV-based number that already
includes basal), and falls back to Apple Health otherwise. See
`docs/HEALTH_INTEGRATION.md` for the full source-priority rules.

Nothing here needs a Mac. Do these steps once; then hand me the three secrets and
I finish the in-app wiring.

---

## 1. Create a Whoop developer app

1. Go to **https://developer.whoop.com** and sign in with your Whoop account.
2. **Create a new app** (Apps → Create).
3. Fill in:
   - **Name:** Calorie Tracker
   - **Redirect URI(s):** add **exactly** this (must match character-for-character):
     ```
     https://calorie-tracker-beta-gold.vercel.app/api/whoop/auth-callback
     ```
     Optionally also add a local one if you ever want to test the flow on your PC:
     ```
     http://localhost:5173/api/whoop/auth-callback
     ```
   - **Scopes:** select all of these —
     ```
     offline
     read:cycles
     read:recovery
     read:workout
     read:sleep
     read:profile
     read:body_measurement
     ```
     > **`offline` is required.** Without it Whoop won't issue a refresh token,
     > and the daily background sync can't run without you re-authorising each
     > time. The others map to: cycles = calorie burn (the one we need now),
     > the rest = recovery/sleep/workout for later features.
4. Save. Whoop shows you a **Client ID** and **Client Secret**. Copy both
   (the secret is shown once).

## 2. Generate a token-encryption key

Your Whoop tokens are stored encrypted at rest. Generate a 32-byte key on your
PC (Git Bash):

```bash
openssl rand -base64 32
```

Copy the output — that's `WHOOP_TOKEN_ENC_KEY`. (Tokens are encrypted with this
key inside the Vercel functions before they're written to Supabase; the key
never goes into the database.)

## 3. Set the environment variables in Vercel

Vercel → Project → Settings → Environment Variables. Add these to
**Production** (and Preview if you want PR previews to work):

| Variable | Value |
|---|---|
| `WHOOP_CLIENT_ID` | from step 1 |
| `WHOOP_CLIENT_SECRET` | from step 1 (mark Sensitive) |
| `WHOOP_REDIRECT_URI` | `https://calorie-tracker-beta-gold.vercel.app/api/whoop/auth-callback` |
| `WHOOP_TOKEN_ENC_KEY` | from step 2 (mark Sensitive) |

> Env-var changes don't redeploy on their own — trigger a redeploy (or it
> applies on the next push) so the functions pick them up.

Nothing goes into Supabase config — Supabase only stores the already-encrypted
token ciphertext in a table. All secrets live in Vercel env, consistent with how
the rest of the app handles secrets.

## 4. Run the schema migration

Once I land the schema migration on `main`, paste
`scripts/migrations/2026-06-30-whoop-oauth.sql` (and the revised
`2026-06-24-health-integration.sql` if you haven't run it yet) into the Supabase
SQL editor and run it. This creates the encrypted token table, the audit log,
and adds the `source` column to `EnergyDaily`.

## 5. Connect

In the app: **Settings → Connect Whoop** → you'll be redirected to Whoop to
authorise → back to CT showing "Whoop connected." Calories start flowing on the
next sync (app open, manual "Sync now", or the daily cron).

---

## What I build (CT side, for reference)

- `api/whoop/auth-start` — PKCE + state, redirect to Whoop authorize URL.
- `api/whoop/auth-callback` — validate state, exchange code, encrypt + store tokens.
- `api/whoop/sync` — pull cycles since last sync, convert kJ → kcal
  (× 0.239006), upsert into `EnergyDaily` as `source = 'whoop'`; refresh tokens
  when near expiry (Whoop rotates refresh tokens — handled).
- Daily Vercel cron + foreground/manual sync.
- Settings UI + the card's source indicator (`Out: 2,341 (whoop)`).
- Token encryption (AES-256-GCM), audit log of refreshes, tokens never sent to
  the client.

## What I need from you

1. The three secrets from steps 1–2 set in Vercel (I can't see them — that's the
   point), **or** sent to me securely if you'd rather I add them.
2. A heads-up once the Whoop app + redirect URI are registered, so I can do a
   live connect round-trip.

Until then I'll build and unit-test the whole flow against the spec; it just
can't do a real round-trip until the app is registered and the env vars are set.
