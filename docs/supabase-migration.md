# Supabase migration plan (devnote #109 — Phase 2)

**Status:** plan only. Not executed this turn. Awaiting greenlight
after Joe sees the scope.

**Alternative for Joe to consider:** if he'd rather not run a
migration, upgrading NocoDB Cloud to the Team plan is **$19/mo**
and gets us from 5 req/s → 60 req/s with **zero code change**
(just update `NOCODB_BASE_URL` if the URL changes; tokens stay
valid). That removes the entire bottleneck Phase 1 is fighting.
This document assumes Joe picks migration over the upgrade.

## Why Supabase

| | NocoDB Free | Supabase Free |
|---|---|---|
| Rate limit | 5 req/s | ~500 req/s (Postgres) + ~30 req/s on API gateway |
| Storage | 1 GB included | 500 MB DB + 1 GB storage |
| Auth | none (we don't use it) | built-in (future option) |
| Schema | UI-managed, opaque | real Postgres — diffable migrations |
| Backups | manual export | nightly auto-backups |
| Cost at our scale | $0 | $0 |
| Migration cost | — | ~1-2 focused weeks |

Supabase is also the natural path if Joe ever shares the app with
family (RLS lets each user see only their own rows).

## Tables to recreate

NocoDB exposes 4 tables we use:

```
FoodEntries  ←  NOCODB_TABLEID_FOODENTRIES
ChatHistory  ←  NOCODB_TABLEID_CHATHISTORY
DevNotes     ←  NOCODB_TABLEID_DEVNOTES
Meals        ←  NOCODB_TABLEID_MEALS
```

Postgres equivalents (Supabase migration SQL — pseudo, not run):

```sql
create table food_entries (
  id            bigserial primary key,
  title         text,
  description   text,
  meal          text check (meal in ('Breakfast','Lunch','Dinner','Snack','Drink')),
  calories      numeric,
  protein_g     numeric,
  carbs_g       numeric,
  fat_g         numeric,
  ai_confidence text check (ai_confidence in ('low','medium','high')),
  photos        jsonb,           -- NocoDB attachment metadata array, kept as-is
  citations     jsonb,           -- array of citation objects
  datetime      timestamptz,
  created_at    timestamptz default now(),
  updated_at    timestamptz default now()
);
create index on food_entries (datetime desc);

create table chat_history (
  id            bigserial primary key,
  role          text check (role in ('system','user','assistant','tool')),
  content       text,
  attachments   jsonb,
  tool_calls    jsonb,
  tool_call_id  text,
  created_at    timestamptz default now()
);
create index on chat_history (id);

create table dev_notes (
  id            bigserial primary key,
  title         text,
  description   text,
  type          text check (type in ('bug','feature','note')),
  severity      text check (severity in ('low','medium','high')),
  status        text check (status in ('open','fixed','wontfix')),
  source        text check (source in ('manual','ai','auto')),
  page          text,
  user_agent    text,
  attachment    jsonb,
  follow_up     text,
  created_at    timestamptz default now(),
  updated_at    timestamptz
);

create table meals (
  id            bigserial primary key,
  title         text,
  description   text,
  kcal          numeric,
  p             numeric,
  c             numeric,
  f             numeric,
  tags          text,
  usage_count   integer default 0,
  created_at    timestamptz default now(),
  updated_at    timestamptz default now()
);
```

Column-name change: NocoDB uses PascalCase (`Title`, `Calories`),
Postgres convention is snake_case. Two options:
- **A) Keep PascalCase columns** to minimize code churn (`select Title from food_entries`). Works in Postgres but unusual.
- **B) Rename to snake_case** and update every consumer. ~50 references across `api/_lib/tools.ts`, `api/chat.ts`, `src/pages/*.tsx`, `src/lib/types.ts`. Bigger blast radius but cleaner.

**Recommend A** for first migration — ship working, refactor names later if it ever matters.

## Attachment / file storage

NocoDB stores image attachments in its own storage and returns
`signedUrl` + `url` + `path` + `mimetype` in the row's
`Attachment` / `Photos` column. We treat this metadata as an
opaque blob (`NocoAttachmentMeta` in `src/lib/types.ts`).

Supabase Storage equivalent:
- Create a `chat-attachments` bucket (public read, authenticated
  write).
- `uploadDataUrl` → `supabase.storage.from('chat-attachments').upload(...)` → returns `path`.
- Read → `supabase.storage.from('chat-attachments').createSignedUrl(path, ttl)` per row read.

The `NocoAttachmentMeta` type stays the same shape — we just
populate `path` + a freshly-signed `signedUrl` on each read. This
preserves the client rendering code as-is.

## Code change scope

### Heavy-touch files

| File | Lines | Change |
|---|---|---|
| `api/_lib/nocodb.ts` → `api/_lib/supabase.ts` | 425 | Full rewrite. `listRecords` / `listAllRecords` / `createRecord` / `updateRecord` / `deleteRecord` / `uploadDataUrl` → Supabase client equivalents. Keep the same exported names so callers don't change. Drop the 5-rps semaphore + retry ladder (Supabase doesn't need them). |
| `package.json` | +1 | Add `@supabase/supabase-js` dep |
| `.env.local` + Vercel env vars | +2 | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`; remove `NOCODB_*` |

### Light-touch files

| File | Change |
|---|---|
| `api/chat.ts` | None (uses `tableIds`, `listAllRecords`, `createRecord` — names preserved) |
| `api/_lib/tools.ts` | None (same) |
| `api/nocodb/entries/*.ts` | Folder rename: `api/nocodb/entries/` → `api/entries/`. Update client fetch URLs (`/api/nocodb/entries` → `/api/entries`). |
| `api/meals/*.ts` | None |
| `api/devnotes/*.ts` | None |
| `api/chathistory/index.ts` | None |
| `src/lib/api.ts` | Update URL `'/api/nocodb/entries'` → `'/api/entries'` |
| `src/lib/types.ts` | None (NocoAttachmentMeta stays) |

### Untouched

Everything in `src/pages/*.tsx`, `src/components/*.tsx`,
`src/lib/diary-cache.ts`, `src/lib/diary-reconstruct.ts`, the
SSE streaming, the AI tool definitions, the prompt — nothing
changes. The data layer is the only thing that swaps.

## Data export from NocoDB → import to Supabase

```sh
# 1. Export each table from NocoDB as JSON (curl loop over
#    /api/v2/tables/<id>/records with pagination).
node scripts/export-nocodb.mjs  # writes data/{food_entries,chat_history,dev_notes,meals}.json

# 2. Create the Supabase project + run the schema SQL above.

# 3. Import the JSON into Supabase using supabase-js batch inserts
#    (chunks of 500 rows).
node scripts/import-supabase.mjs  # reads data/*.json, posts to Supabase

# 4. For attachments: walk every Photos/Attachment column,
#    re-download the file from NocoDB's signedUrl, re-upload
#    to Supabase Storage, rewrite the metadata path.
node scripts/migrate-attachments.mjs
```

Both scripts are throwaway — not committed long-term.

## Env-var swap

```diff
- NOCODB_BASE_URL=https://app.nocodb.com
- NOCODB_API_TOKEN=...
- NOCODB_TABLEID_FOODENTRIES=...
- NOCODB_TABLEID_CHATHISTORY=...
- NOCODB_TABLEID_DEVNOTES=...
- NOCODB_TABLEID_MEALS=...
+ SUPABASE_URL=https://<project>.supabase.co
+ SUPABASE_SERVICE_ROLE_KEY=<service-role-key>  # server-only, never exposed to client
```

## Rollback plan

1. Keep the NocoDB project alive for 30 days after cutover.
2. The migration is one-way at the data layer but TRIVIALLY
   reversible at the URL layer: redeploy the `api/_lib/nocodb.ts`
   branch with the original env vars set in Vercel.
3. Writes during the dual-run window aren't replicated to NocoDB
   — if rollback is needed within 30 days, we'd lose any new rows
   created on Supabase. Acceptable for a single-user app where
   data velocity is ~10 rows/day.

## Timeline

| Day | Work |
|---|---|
| 1 | Create Supabase project, run schema SQL, set Vercel env vars |
| 2 | Write `api/_lib/supabase.ts` with the 6 functions matching the nocodb.ts surface |
| 3 | Wire `api/_lib/tools.ts` + `api/chat.ts` to the new module. tsc/lint/build clean. |
| 4 | Migrate attachment storage. Test photo upload + render. |
| 5 | Data export + import dry run on a clone Supabase project |
| 6 | Production cutover: pause writes, do final NocoDB → Supabase sync, flip env vars, smoke-test |
| 7-10 | Bake period. Monitor logs. NocoDB stays on standby for rollback. |

**Realistic: 1.5-2 weeks** including testing + bake.

## Decision Joe needs to make

Pick one:

- **OPTION 1 — Upgrade NocoDB ($19/mo)**: zero code, click a button, instant fix. Ongoing cost.
- **OPTION 2 — Migrate to Supabase (free, 1.5-2 weeks of work)**: more upfront effort, but $0/mo and a better long-term substrate.

I'd ship Phase 1 first regardless (it's pure waste reduction
that helps either way). Then Joe picks 1 vs 2.

If neither is decided, Phase 1 alone may be enough to keep the
app functional on NocoDB free — but we'll be one busy day away
from re-hitting the cap.
