# Calorie Tracker — Current State Audit

**Date:** 2026-07-11 19:30 EDT · **Auditor:** Claude Dispatch · **Method:** direct
inspection only (live prod DB via pooler, live web bundle via curl, git/gh, repo
files). No assumptions — every claim below is backed by a check run today. Where a
fact needs a source I can't reach (Vercel dashboard, Joe's phone), it's marked
**NEEDS JOE**.

---

## TL;DR — the five things that actually matter

1. **Joe is right: Apple Health connect + weight both work.** They read HealthKit
   **live on-device** and don't touch Supabase. Fully consistent with everything
   below. My earlier "migrations never applied" finding was *true about the tables*
   but was **never the cause of any user-visible symptom** — connect/weight never
   depended on those tables.
2. **The #1 reason workouts don't show: the native shell.** `readWorkouts` exists
   **only in native build 1.0.21**, built **today at 19:05 EDT**. Any earlier build
   reads weight fine but has **no workout-reading capability at all**. If Joe hasn't
   re-sideloaded 1.0.21 from `/ios/`, the (deployed) workout UI has nothing to show.
   **This is the top actionable gap.**
3. **Health data is not persisted anywhere.** All four health tables exist but hold
   **0 rows**. The sync engine that would *write* to them (Phase 4) is not built.
   Weight/energy are ephemeral live reads — no server history, no cross-device.
4. **A second silent bug was fixed today by accident.** The 2026-07-06 chat
   model/cost-attribution migration was *also* never applied — chat rows were
   silently storing NULL `ModelUsed`/`ModelTier`/`CacheCreationTokens`. Applying the
   health migrations swept it in; attribution now records going forward (historical
   rows stay NULL).
5. **Whoop is not built.** No API code, no table — a branch and a setup doc only.

---

## 1. Production deployment state

| Item | Value |
|---|---|
| `main` HEAD | `f7d4083` — *Merge PR #23 (auto-apply Supabase migrations)* |
| Prev substantive | `150f5f9` PR #18 (workout itemization) · `9baf3db`/`b9b053d` PR #22 (journal) |
| Open PRs | **none** |
| Web production URL | `https://calorie-tracker-beta-gold.vercel.app` (from `capacitor.config.ts` + `ios-build.yml`) |
| Web deploy state | **Current with main** — live bundle `index-BQBU7Eia.js` contains the workout UI (`Also seen`, `Treat as separate`, `Ambient activity`) and energy UI (`Deficit`, `Basal`). Vercel auto-deploys on push to main. |
| Exact Vercel deploy time/URL | **NEEDS JOE** (Vercel dashboard — no CLI/token here) |

**Merged PRs (last ~20 days, newest first):**

| PR | Shipped | Merged |
|---|---|---|
| #23 | Auto-apply Supabase migrations on merge (runner + GH Action) | 07-11 |
| #22 | Journal: workouts shipped + OTA diagnosis | 07-11 |
| #21 | Chat: incremental conversation caching (tail cache breakpoint) | 07-06 |
| #20 | Chat: model/cache **attribution telemetry** + cost estimator | 07-06 |
| #19 | Chat: revive dead compaction summarizer + bound input | 07-06 |
| #18 | Diary: **workout itemization** + swipe-to-ignore (+ dup handling) | 07-11 |
| #17 | Polish: Profile layout overrun fix + Energy card tightening | 07-03 |
| #16 | Chat: day separation (dividers + day markers) | 07-02 |
| #15 | Settings: birth date replaces age; weight locks to AH; declutter | 07-02 |
| #14 | Diary: In/Out/Deficit view + **auto-BMR basal** (Out needs no AH) | 07-02 |
| #13 | Chat: remove Energy Balance card from Chat (Diary-only) | 06-30 |
| #12 | Health: diagnostics panel for native Connect | 06-29 |
| #11 | Health: never dead-end the Connect button on web | 06-29 |
| #10 | Chat: single-knob turn limits + raised round caps | 06-29 |
| #9 | Chat: drop the "say go on" recovery copy (#206) | 06-29 |
| #8 | Chat: stop turn-recovery loop; Tier 1 → Haiku (#206) | 06-28 |
| #7 | Chat: provider-mixed model routing (Gemini/Sonnet/Opus) | 06-27 |
| #6 | Health: Energy Balance dashboard (Phase 3) | 06-29 |
| #5 | Chat: autonomous tiered model routing | 06-27 |
| #4 | Chat: activity-aware timeout watchdog (#205) | 06-27 |
| #3 | Chat: fix ReferenceError crashing every turn (#204) | 06-27 |
| #2 | Chat: surface real model errors on multimodal (#203) | 06-26 |

No WIP branches with local uncommitted work (tree clean). Many stale merged
`claude/*` branches exist locally but carry no unshipped work.

---

## 2. Supabase schema state (live, queried today)

**All public tables** (row counts are live):

| Table | Rows | RLS | Notes |
|---|---|---|---|
| `ChatHistory` | 1090 | ✅ | chat log |
| `DevNotes` | 208 | ✅ | in-app backlog |
| `FoodEntries` | 193 | ✅ | + `SyncedToHealthAt` column present (unused, sync not built) |
| `user_preferences` | 1 | ✅ | Joe's settings |
| `EnergyDaily` | **0** | ✅ | health — empty |
| `WeightSamples` | **0** | ✅ | health — empty (weight is a live read, not stored) |
| `HealthWorkouts` | **0** | ✅ | health — empty |
| `HealthSyncLog` | **0** | ✅ | health — empty |
| `Meals` | 0 | ✅ | saved-meals scaffold |
| `schema_migrations` | 4 | — | **new today** — migration tracker |

**Absent:** `UserHealthGoals`, `whoop_oauth_tokens` (neither built).

**`schema_migrations` contents** (all applied today, 23:21 UTC, by Dispatch):
`2026-06-15-add-token-usage-columns`, `2026-06-24-health-integration`,
`2026-07-05-health-workouts`, `2026-07-06-add-model-attribution-columns`.

**Migration automation path — the real answer to "who applies these":**
- There is **no `supabase/` dir**, no Supabase CLI, no `db push`. Migrations live in
  `scripts/migrations/*.sql`.
- **Historically:** an agent hand-ran `scripts/migrations/run-supabase-sql.mjs`
  against the pooler. That's why gaps happened — if no agent ran it, it never
  applied. **The 06-24, 07-05, and 07-06 migrations had all silently missed prod
  until today.**
- **Now (as of PR #23):** `scripts/migrations/apply-pending.mjs` + the `db-migrate`
  GitHub Action auto-apply pending dated migrations on merge to main. It **no-ops
  until Joe adds two GitHub repo secrets** (`SUPABASE_URL`,
  `SUPABASE_PROJECT_PASSWORD`) — a one-time GitHub task, not Supabase.
- `2026-06-25-storage-attachments-rls.sql` is intentionally **not** auto-applied
  (flips global storage RLS; deliberate pre-JWT-auth step). Still latent.

---

## 3. Feature state — shipped vs in Joe's hands

"Web" features ship via Vercel (in Joe's hands after a cold-start reload). "Native"
features need a re-sideload of the right build.

| # | Feature | State | Where it lives |
|---|---|---|---|
| 1 | Apple Health **connect** | ✅ **Working** (Joe confirmed) | Native plugin (build ≤20+) |
| 2 | **Weight** read from AH | ✅ **Working** (Joe confirmed) — live read, not stored | Native `readWeight` |
| 3 | Basal + Active energy | ⚠️ **Partial** — basal=auto-BMR (works, no AH needed); active=live AH `readEnergy` (needs plugin). Neither persisted. | Web (basal) + Native (active) |
| 4 | Energy Balance card — Diary DAY | ✅ Shipped | Web |
| 5 | Energy Balance card — WEEK/MONTH | ✅ Shipped | Web |
| 6 | Profile Male/Female layout fix | ✅ Shipped (PR #17, `under burn` also gone) | Web |
| 7 | Basal/Active decomposition under OUT | ✅ Shipped | Web |
| 8 | "under burn" caption removed | ✅ Shipped (grep: 0 occurrences) | Web |
| 9 | Weight **sparkline** on card | ✅ Shipped (`WeightSparkline`, SVG polyline; ≥2 samples) | Web |
| 10 | Workout itemization + dup handling | 🟥 **UI live, data blocked** — needs native **1.0.21** (`readWorkouts`, built today). See gap #1. | Web UI + Native plugin |
| 11 | Model routing (Haiku/Sonnet/Opus) | ✅ Shipped (PRs #5, #7) | Server (`api/`) |
| 12 | Cost/usage tracker | ⚠️ Shipped **but** attribution columns were unapplied until today → historical rows NULL; correct going forward | Server + DB |
| 13 | Whoop OAuth | 🟥 **Not built** — branch `feat/whoop-oauth-integration` + `docs/WHOOP_SETUP.md` only; no API, no table | — |
| 14 | Server-side turn resilience | ✅ Shipped (PR #10; #4/#8 watchdog+loop fixes) | Server |
| 15 | "say go on" removal (#206) | ✅ Shipped (PR #9) | Server/Web |
| 16 | Chat day separation | ✅ Shipped (PR #16) | Web |
| — | Compaction summarizer revive | ✅ Shipped (PR #19) | Server |
| — | Incremental prompt caching | ✅ Shipped (PR #21) | Server |
| — | Diagnostics panel (native Connect) | ✅ Shipped (PR #12) | Web/Native |

---

## 4. OTA / update state — two independent channels

**There is no Capgo / EAS Update.** Updates flow two separate ways:

**A) Web content (where ~all UI/features live).** `capacitor.config.ts` sets
`server.url` to the live Vercel deploy, so the WebView loads production. Push to main
→ Vercel deploys → PWA (`registerType:'autoUpdate'`) swaps the service worker in the
background, applied on **cold start / reload**. If Joe backgrounds (not force-quits)
the app, he keeps a stale bundle. **No visible update prompt.**

**B) Native shell (plugins only: HealthKit, widgets, photos).** `ios-build.yml`
builds a signed IPA on `ios/**` pushes to main and commits it to `public/ios/`;
iPhone Safari installs it from `/ios/`. **Manual sideload — no auto-prompt, no in-app
version check.**

| Native OTA fact | Value |
|---|---|
| Latest build at `/ios/` | **1.0.21** (build 21), commit `150f5f9`, built **2026-07-11T23:05:57Z** (19:05 EDT) |
| First build with `readWorkouts` | **1.0.21** (only) |
| First build with `readWeight`/`readEnergy`/`writeNutrition` | the original plugin commit `cd2fcef` (build ≤20) |
| Client version-manifest check | **None** — nothing in-app fetches `/ios/version.json`; only a manual "check for iOS updates" link in Settings |
| Build Joe's phone is on | **NEEDS JOE** — check Settings build number. Weight works ⇒ ≥ the plugin build. If **< 1.0.21**, workouts can't appear. |

---

## 5. Design Journal / cross-agent coordination

Two agents write the journal: **Claude Dispatch** (this one) and **Claude Code**
(Joe's VS Code agent). Recent split:

- **Claude Code** owned the **chat/token/cost** track: PR #14 (In/Out/Deficit +
  auto-BMR basal), #15 (settings/birth-date), #16 (chat day-separation), and the
  token trio #19/#20/#21 (summarizer, attribution telemetry, incremental caching).
  Its 07-06 entry **explicitly flagged** the 07-06 migration as unapplied *and* noted
  "the 06-24 health migration is STILL unapplied too" — the warning was on record;
  nothing acted on it until today.
- **Claude Dispatch** owned the **health/energy/workout** track: PRs #6, #11, #12,
  #17, #18, #23, plus today's migration apply + automation.
- **No current collisions.** Both tracks touch different files. The one shared
  dependency was migrations — now automated.

---

## 6. Biggest gaps: what agents THINK is shipped vs what's ACTUALLY in Joe's hands

1. **Workouts: "shipped" ≠ visible.** Code + web UI are 100% live, but workout
   *reading* is native and lives **only in build 1.0.21 (built today)**. Until Joe
   re-sideloads 1.0.21 from `/ios/`, the feature has no data. **→ Action: Joe
   installs `/ios/` build 1.0.21, confirms Settings shows 1.0.21, then checks Diary
   DAY.** This is the single highest-leverage fix.
2. **"Apple Health is integrated" overstates it.** Reads work live; **nothing is
   persisted** (all health tables 0 rows) and **no sync engine exists**. No history,
   no cross-device, no backfill. The tables are ready; the writer isn't built.
3. **No update discoverability.** Neither channel prompts Joe. He can sit on a stale
   web bundle *and* a stale native shell indefinitely with no signal. Every "why
   don't I see X" has historically traced back to this. **→ Candidate: in-app
   `/ios/version.json` check + a "reload for latest" nudge.**
4. **Cost telemetry was silently degraded for ~5 days** (07-06 → today): attribution
   columns unapplied, so every chat row wrote NULL model/tier/cache-creation.
   Fixed forward today; historical rows can't be recovered.
5. **Whoop is perceived as "in progress" but is design-only.** No code path exists.
   Any expectation of Whoop calories flowing in is unfounded today.
6. **Migration application was never automated until today.** Three migrations
   missed prod silently. PR #23 closes the mechanism, but it's **inert until Joe adds
   the two GitHub secrets** — so the gap isn't fully closed yet.

---

### One-line answer for Joe
Everything you *see* is real and current on the web; the two things standing between
you and the rest are **(a) re-installing the iOS app build 1.0.21 for workouts** and
**(b) knowing that "Apple Health" is live-read-only today — persistence, Whoop, and
history aren't built yet.**
