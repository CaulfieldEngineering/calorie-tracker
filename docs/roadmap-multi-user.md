# Roadmap — Multi-User Scaling (devnote #120)

Status: **planned, not started.** Roadmap doc only — no code yet.

Filed: 2026-05-28. Devnote: #120 (Type=feature, Severity=medium, Status=open).

---

## Why now

Joe wants to field-test with his wife as the second user — same app, her own data, no leakage in either direction. Current app is hard-coded single-user: every API call hits Supabase with the `service_role` key (bypasses RLS); FoodEntries, Meals, ChatHistory, DevNotes all live in one shared namespace; Settings live in `localStorage` on Joe's device.

Joe's framing of the problem was "do new signups get new databases / API keys?" The answer is: no, that's over-engineered. The standard pattern is one shared Supabase project + Supabase Auth + Row Level Security. Every signup gets a row in `auth.users` with a UUID; every existing row gets tagged with that UUID; PostgREST automatically enforces "only your rows are visible" at the database layer.

This scales effortlessly from 2 (Joe + wife) to thousands of users on Supabase's free tier before you'd consider partitioning.

## Recommended architecture: shared project + Auth + RLS

```text
┌─────────────────────────────────────────────────────┐
│ Supabase project (existing)                         │
│                                                     │
│  auth.users         (Supabase-managed table)        │
│   - id (uuid)                                       │
│   - email                                           │
│   - encrypted_password                              │
│                                                     │
│  FoodEntries (NEW column: user_id uuid → auth.users)│
│  Meals       (NEW column: user_id uuid → auth.users)│
│  ChatHistory (NEW column: user_id uuid → auth.users)│
│  DevNotes    (NEW column: user_id uuid → auth.users)│
│  user_preferences  (NEW table — calories goal, etc) │
│                                                     │
│  RLS POLICY on every table:                         │
│    auth.uid() = user_id                             │
└─────────────────────────────────────────────────────┘
```

### Why not per-user Supabase projects

- Operational cost: each project needs its own URL, keys, dashboard. Joe would need to provision them via Supabase's management API and store the credentials somewhere safe per user.
- Schema drift: every migration has to run N times.
- Cross-user features become impossible (admin view, aggregate stats, future shared-meal templates).
- Supabase free tier: 2 projects per account. Joe would hit the limit at 2 field-test users.

RLS-isolated rows in one shared project is what Supabase was designed for. It is operationally trivial and the security model is enforced at the database layer — even a compromised API endpoint can't leak across users.

## Implementation outline

Roughly 1 week effort. Phases are sequential but small.

### Phase 1 — Enable Supabase Auth (1 day)

In the Supabase dashboard:
- Authentication → Providers → enable Email (password). Magic-link is also fine; Joe's wife probably wants the simpler password flow.
- Configure SMTP (Supabase's default for low volume is fine for field test; Resend or Postmark later).
- Set Site URL to the Vercel deployment.
- Disable email confirmation for the field-test phase (toggle on later when going public).

### Phase 2 — Schema migration: add user_id column (1 day)

```sql
-- Add user_id column to every per-user table. Nullable initially so
-- the backfill can run before NOT NULL is enforced.
ALTER TABLE "FoodEntries"  ADD COLUMN user_id uuid REFERENCES auth.users(id);
ALTER TABLE "Meals"        ADD COLUMN user_id uuid REFERENCES auth.users(id);
ALTER TABLE "ChatHistory"  ADD COLUMN user_id uuid REFERENCES auth.users(id);
ALTER TABLE "DevNotes"     ADD COLUMN user_id uuid REFERENCES auth.users(id);

-- Backfill every existing row to Joe's auth.uid. He signs up first,
-- gets his uuid, then this UPDATE runs once.
--
-- Replace <JOE_UUID> with the actual auth.users.id after signup.
UPDATE "FoodEntries"  SET user_id = '<JOE_UUID>' WHERE user_id IS NULL;
UPDATE "Meals"        SET user_id = '<JOE_UUID>' WHERE user_id IS NULL;
UPDATE "ChatHistory"  SET user_id = '<JOE_UUID>' WHERE user_id IS NULL;
UPDATE "DevNotes"     SET user_id = '<JOE_UUID>' WHERE user_id IS NULL;

-- Now enforce NOT NULL.
ALTER TABLE "FoodEntries"  ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE "Meals"        ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE "ChatHistory"  ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE "DevNotes"     ALTER COLUMN user_id SET NOT NULL;

-- Index for fast per-user reads.
CREATE INDEX idx_food_entries_user_id  ON "FoodEntries"(user_id);
CREATE INDEX idx_meals_user_id         ON "Meals"(user_id);
CREATE INDEX idx_chat_history_user_id  ON "ChatHistory"(user_id);
CREATE INDEX idx_dev_notes_user_id     ON "DevNotes"(user_id);

-- New per-user preferences table replacing localStorage Settings.
CREATE TABLE user_preferences (
  user_id          uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  daily_kcal       integer NOT NULL DEFAULT 2200,
  daily_protein_g  integer NOT NULL DEFAULT 160,
  reasoning_model  text,
  vision_model     text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
```

### Phase 3 — Enable RLS (half a day)

```sql
ALTER TABLE "FoodEntries"     ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Meals"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ChatHistory"     ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DevNotes"        ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_preferences  ENABLE ROW LEVEL SECURITY;

-- Per-table policy: a user can read / write only their own rows.
CREATE POLICY "owner_only" ON "FoodEntries"
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- (repeat the same policy for Meals, ChatHistory, DevNotes, user_preferences)
```

The `service_role` key bypasses RLS entirely — Joe's existing server-side adapter uses that key, so until Phase 4 lands the API will keep working for him but every user would see everyone's data. Phase 4 fixes that.

### Phase 4 — Server-side adapter: per-request JWT instead of service_role (2-3 days)

Current `api/_lib/supabase.ts` instantiates a single client with `SUPABASE_SERVICE_ROLE_KEY`. That bypasses RLS by design (it was correct for single-user).

New pattern: every API endpoint extracts the user's JWT from `Authorization: Bearer ...` and creates a per-request client scoped to that JWT. PostgREST validates the JWT, sets `auth.uid()`, and RLS automatically filters every query.

```ts
// api/_lib/supabase.ts (new shape)

export function supabaseForRequest(req: Request) {
  const auth = req.headers.get('authorization') ?? ''
  const jwt = auth.startsWith('Bearer ') ? auth.slice(7) : null
  if (!jwt) throw new HttpError(401, 'No auth token')

  return createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_ANON_KEY!,
    { global: { headers: { Authorization: `Bearer ${jwt}` } } },
  )
}
```

Every endpoint touches this. Inventory of files to update:

- `api/_lib/supabase.ts` — replace single-client default with `supabaseForRequest`
- `api/chat.ts` — read JWT, pass through to tool executors
- `api/entries/index.ts` — read JWT
- `api/chathistory/*` — read JWT
- `api/devnotes/*` — read JWT
- `api/meals/*` — read JWT
- `api/upload-image.ts` — read JWT (Storage uploads scoped by RLS too)
- All `api/_lib/tools.ts` tool executors that take a `supabase` arg — propagate the per-request client through

Auto-bug reporter (#79) needs special handling: it creates a DevNote on behalf of the user but the user's JWT may have expired or be malformed (that's literally why we're auto-reporting). Two options:
- (a) Keep `service_role` for auto-bug creation only, but tag the row with the user_id we have.
- (b) Skip auto-bug creation when JWT is invalid; surface a softer error instead.

Recommend (a) — auto-bugs are operational, not user-facing data.

### Phase 5 — Client auth flow (1-2 days)

Use `@supabase/supabase-js` browser client. Persists session via localStorage; auto-refresh handles JWT expiry.

```ts
// src/lib/auth.ts
import { createClient } from '@supabase/supabase-js'

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL!,
  import.meta.env.VITE_SUPABASE_ANON_KEY!,  // anon, NOT service_role
)
```

New screen at `/login`:
- Email + password fields
- Sign In / Sign Up toggle
- On success: `supabase.auth.signInWithPassword(...)` → JWT in localStorage → redirect to Chat

`src/lib/api.ts` updated to attach `Authorization: Bearer <JWT>` to every request:
```ts
const { data: { session } } = await supabase.auth.getSession()
headers.Authorization = `Bearer ${session?.access_token}`
```

App.tsx adds a session guard: if no session, redirect to /login.

Sign out: `supabase.auth.signOut()` + clear localStorage caches (Chat, Diary, Settings).

### Phase 6 — Settings → user_preferences migration (half a day)

Current Settings (calories goal, protein goal, model choice) live in `localStorage` per device. That's per-device, not per-user — wrong for multi-user.

Move to `user_preferences` table. `loadSettings` reads from DB; `saveSettings` writes to DB. Keep `localStorage` only as a fast-paint cache (read from DB on auth, hydrate the cache, serve cache thereafter).

## Field-test rollout

| Phase | Who | What happens |
|---|---|---|
| 0 (now) | Joe | Single-user, no auth. Status quo. |
| 1 | Joe alone | Auth enabled. Joe signs up. Backfill SQL runs. Joe's experience unchanged. |
| 2 | Joe + wife | Wife signs up. She gets clean slate (zero entries, zero meals, zero chat). She uses the same Vercel URL. |
| 3 (later, optional) | Joe as admin | Admin dashboard with aggregate stats — total users, total entries logged, top tools — but no per-user data leakage. |

## Shared resources stay shared

These do **not** get per-user keys; cost is bounded by usage, not seat count:

| Resource | Key | Why shared |
|---|---|---|
| OpenRouter (AI) | `OPENROUTER_API_KEY` | Server-side only. Joe pays. Per-user spend caps possible later. |
| Tavily (web search) | `TAVILY_API_KEY` | Server-side only. Free tier 1000 searches/mo covers a dozen users. |
| Supabase Storage (photos) | `SUPABASE_SERVICE_ROLE_KEY` for uploads | Storage buckets get RLS policies too — photos are owner-only just like DB rows. |

## Inventory: places that currently assume single-user

Things the multi-user migration has to touch. Scan turned up:

- `api/_lib/supabase.ts` — one shared service-role client (Phase 4)
- `src/lib/settings.ts` — localStorage UserSettings (Phase 6)
- `api/chat.ts` BASE_SYSTEM — references "Joe" by name in a few places; could parameterize to "the user" or pass username via auth context (cosmetic, low priority)
- `src/lib/errorReporter.ts` — auto-bug create assumes service_role; needs auth-fallback path (Phase 4)
- `memory/MEMORY.md` files — Joe's auto-memory references his name. Per-user memory is a separate, much larger problem; out of scope.
- `src/lib/diary-cache.ts` — localStorage cache keyed by date range, not user. Need to scope cache keys by user_id once auth lands so sign-out + new sign-in doesn't show the previous user's diary.
- `src/lib/deletion-queue.ts` — sessionStorage, but sessionStorage is per-tab not per-user. If two users share a phone (unlikely but possible), tab-local is fine. Negligible risk.
- `src/lib/chat-error.ts` (NEW #118) — same: sessionStorage, per-tab, fine.

## Open questions for Joe to decide later

- Email confirmation on signup: off for field test, on for public?
- Password requirements: defaults are 6 chars, want stronger?
- Username vs email: emails only for now; usernames later if wanted.
- Allow wife (or anyone) to invite their own further users, or invite-only via Joe?
- Subscription tier (later): is there ever a paid version, or does Joe absorb costs forever?
- Per-user OpenRouter budget cap: implement now or wait until 5+ users?

## What this devnote does NOT cover

- Social features (shared meals between users, leaderboards, etc.)
- Per-user admin UI for managing other accounts
- Migration off Supabase if costs ever balloon
- HIPAA / GDPR compliance (relevant if going public; out of scope for field test)
- Stripe / payment integration (not needed for field test)

## Cross-references

- Architecture decisions: `memory/architecture.md` (PWA-first, Vercel free tier, OpenRouter multi-model) all stay valid.
- Related: `docs/supabase-migration.md` (the #112 NocoDB → Supabase migration) — every table we just migrated is in scope for the user_id column add.
- Related: `docs/roadmap-ios-native.md` (#119) — iOS app uses the same auth flow; Capacitor + supabase-js work together unchanged.
