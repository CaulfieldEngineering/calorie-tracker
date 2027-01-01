# Design Journal

Cross-agent work log for **Calorie Tracker**. Two AI agents collaborate on this
repo — **Claude Code** (in Joe's IDE) and **Claude Dispatch** — often at the same
time. This file is the narrative glue between them: it answers *"what is the other
agent doing right now / what did they just change, and why?"* so we don't collide,
duplicate work, or undo each other.

It **complements, does not replace**:
- **git log** — the exact diffs (the *what*).
- **DevNotes** (in-app Settings → Dev Notes) — the backlog of bugs / features.
- **`memory/` + `docs/`** — durable decisions & gotchas (e.g. "api/ is not
  typechecked", "Supabase auth is off; storage RLS latent").

---

## How to use this — BOTH agents, every session

1. **Before** starting substantial work: skim **In flight** + the last few **Log**
   entries. If another agent owns the files/area you're about to touch, coordinate
   (pick a different task, or note the overlap and proceed carefully).
2. **When you start** substantial work: add/refresh your row in **In flight**.
3. **After** a meaningful edit (a commit, a shipped change, a branch push): add a
   **Log** entry — newest first — with a real **date + time** (run `date` for it;
   don't guess).
4. **Clear your In flight row** when the work ships or you stop.
5. Keep entries tight. This is a **convention, not a git hook** — there's no
   automation enforcing it, so discipline is what keeps it trustworthy. Prose about
   *why* is the value; git already has the *what*.

**Entry format** (copy this):

```
### YYYY-MM-DD HH:MM TZ — <Agent> — <short title>
- **What:** one or two lines.
- **Why:** the bug / goal / reason.
- **Files/area:** the main paths touched.
- **Status:** in-progress | shipped to main | on branch <name> | PR #N.
- **Coordination:** what the other agent must know — "don't touch X", "this
  changes the shape of Y", "migration Z must be applied", "superseded my earlier
  plan for W", etc.
```

---

## In flight

_Clear your row when the work ships or you stop. One row per active thread._

| Agent | Started | Working on | Files / area | Branch | Note |
|---|---|---|---|---|---|

---

## Log — newest first

### 2027-01-01 17:25 EST — Software Engineer — The widget follows light and dark
- **What:** the Home Screen widget follows the phone's light or dark, with Appearance (Automatic, Light, Dark) in Edit Widget. Its icons are the green, and its buttons can be read on tinted and clear Home Screens.
- **Why:** it followed the app's own setting and had no choice of its own.
- **Files/area:** `ios/App/CalorieWidget/` (new `WidgetLook.swift`, shared with other apps' widgets), `ios/ci/add-tests.rb`, the widget pictures in `HealthChecks.swift`. `widget-bridge.ts` no longer sends the app's dark setting to the widget. The widget now needs iOS 17.
- **Decisions:** the widget's kind is unchanged, so one already placed stays. The choice is kept as text, because the iOS 26.5 simulator hands a widget an AppEnum's default whatever was picked.

### 2027-01-01 — Software Engineer — A home of its own
- **What:** the hosted version is replaced by one server on a computer at home (`server/`, SQLite), a new app that keeps every change until it has arrived (`src/`), and an iPhone app that carries its page inside (`ios/`).
- **Why:** to be used daily without outside services, and with little model use: an entry with its calories or a saved meal asks no model.
- **Decisions:** the old tables and numbers were kept, so Apple Health and the food log that follow an entry by its number see no new ones. Health is written only from rows the server has given back, so an entry still waiting is never written twice. The iPhone checks are added to the Xcode project on the build machine only.
- **Old documents** are in `docs/old/`.

### 2026-10-26 12:59 EDT — Claude Code [Opus] — /api lockdown: per-device keys, enforced
- **What (Joe):** "Yeah you can lock it down." Every `/api/*` route (chat, chat-event, chathistory, entries, meals, devnotes, upload-images) now 401s without a credential: a per-device key (`x-device-key`) or the Claude agent token. Write-up + security note: `docs/claude-access.md` → "Who can call the API".
- **Why device keys, not Supabase Auth:** Phase E needs Vercel env + Supabase dashboard config, and its magic link opens in Safari, not the iOS WebView (native deep-link rebuild). Device keys are HMACs of a random device id with a server-only secret (`DEVICE_KEY_SECRET` or the service-role key): stateless, no env, no rebuild, no secret in the bundle. A Bearer JWT is deliberately not a credential (with no anon key it falls back to service_role).
- **Rollout:** step 1 (0b22a79 / bfdc98e / a0e3936) app enrolls + sends keys, server open; verified live in WebKit (iPhone 13 profile) and Chromium: every call carried the key, Diary loaded, no errors. Step 2 (5e22a56) `ENFORCE = true`. Auto-enrollment stays open until **2026-10-29 12:00 EDT** so Joe's phone and browsers pair silently; after that a new device shows "Pair this device" and needs `cal.mjs approve <code>`.
- **Deploy failure:** 0b22a79 failed on Vercel ("No more than 12 Serverless Functions … Hobby"); prod kept serving 1756a18 meanwhile. Fixed in bfdc98e: pairing lives in `api/_lib/access-route.ts`, reached via a `vercel.json` rewrite `/api/access → /api/entries?__route=access`. **We're at the cap (12 incl. `api/chat.test.ts`): never add an `api/*.ts` file; put code in `api/_lib/`.**
- **Agent marker:** Source column still not in prod (db-migrate Action evidently has no secrets). Agent rows now also carry a tier-6 `source_type: 'claude-agent'` citation; `isAgentRow` accepts either, so the edit/delete guard works today (verified: own rows edit/delete without force; Joe's #327 refused).
- **Verified after enforce:** 11 routes 401 without key, Bearer-only 401, forged key 401; with key all 200; fresh WebKit + Chromium devices and a pre-paired device load cleanly; log/read/delete via device key; chat passes the gate; photo signed URL 200; approval-code pairing returns a key. Test rows #328–#337 on 2099 dates all deleted. tsc -b, 463 tests, lint (2 pre-existing), build, api tsc 36 = baseline.
- **Escape hatches (Vercel env):** `API_AUTH_ENFORCE=0`, `API_ENROLL_OPEN=1`, `REVOKED_DEVICES`, `DEVICE_KEY_SECRET`.
- **Coordination (Dispatch):** any new route must start with `if (!requireAccess(req, res)) return`. `api/whoop/*` would exceed the function cap: route it through an existing function. `src/lib/health/*` untouched.

### 2026-10-26 12:23 EDT — Claude Code [Opus] — Claude agent access to the food log
- **What (Joe):** "I want to keep the app but it'd be nice if you could add data into the same interface." Token-gated agent mode on the EXISTING `/api/entries` + `/api/entries/:id` routes (header `x-agent-token`), plus a CLI on the mini PC (`C:\Users\<you>\.held\calorie\cal.mjs`, outside git/Dropbox). Full write-up: `docs/claude-access.md`.
- **Why this shape:** no new function file (the project is at/near the Hobby function cap); agent bodies go through the chat tool's own `normalizeArgs` + `saveEntryFieldErrors` (now exported from `api/_lib/tools.ts`), so rows match what the in-app assistant writes. Custom header, not Bearer, because a Bearer header flips `getAuthHeadersFromRequest` into JWT mode. Only the token's SHA-256 is committed (`api/_lib/agent.ts`); `CLAUDE_AGENT_TOKEN_SHA256` env overrides it.
- **Marker:** new migration `2026-10-26-food-entries-source.sql` adds nullable `FoodEntries.Source` ('claude' for agent rows). Agent PATCH/DELETE refuse non-claude rows without `?force=1`. Until the column exists, agent creates still succeed, untagged (fallback), and the guard then treats them as not-Claude's.
- **Files/area:** `api/_lib/agent.ts` (+test), `api/entries/index.ts`, `api/entries/[id].ts`, `api/_lib/tools.ts` (export only), the migration, `docs/claude-access.md`.
- **Status:** **shipped to main** (295eb44). tsc -b clean, 459 tests green, lint unchanged (2 pre-existing), build clean, standalone api tsc 36 (= baseline). Live-tested on 2099-01-01/02: add, list, get, update (time + calories, read back, UTC correct), 403 guard, 401 bad token, delete; test rows #328/#329 removed. No-header app GET unchanged; live app loads.
- **Open:** as of 12:23 the Source column was NOT live in prod (the db-migrate Action either has no secrets or didn't run; couldn't check, `gh` unauthenticated). **Security finding, not fixed:** every `/api/*` route is callable by anyone with the URL, no secret (service_role): food log, chat history, meals, devnotes, and `/api/chat` spends OpenRouter credit. Joe's call.
- **Coordination:** additive only; nothing in `src/` or `src/lib/health/*` touched. App requests never send `x-agent-token`.

### 2026-08-17 04:43 EDT — Claude Code [Opus] — Energy card: "connect Apple Health" nudge now keys off the CONNECTION, not activity
- **What:** Closes **Dispatch's 2026-07-15 TRIAGE item #3** (Joe greenlit it).
  The caption "Out is basal only — connect Apple Health…" was rendered on
  `outKnown && !summary.hasActive`; it's now `outKnown && !healthReady`, where
  `healthReady = data.available === true && data.connected`.
- **Why:** `hasActive` answers "did this window record active energy" — a
  different question from "is Apple Health connected". Any zero-activity window
  told Joe to connect Health he already had connected: **every rest day**. The
  day card now rendering on past days (entry below) made it far more visible,
  which is what surfaced it. `available` starts `null` while the native check
  is in flight, so the condition requires an explicit `true` and doesn't flash
  the nudge on first paint.
- **When Health IS connected and the day was quiet, nothing renders** — the Out
  breakdown already reads "N basal" with no active term.
- **Files/area:** `src/components/EnergyBalanceCard.tsx` only (new `healthReady`
  prop on `Body`). `src/lib/health/*` still untouched — `hasActive` remains on
  the `AverageBalance` interface, just no longer consumed by the card.
- **Status:** **shipped to main.** `tsc -b` clean, build clean, **451 tests
  green**, lint unchanged (2 pre-existing), standalone api tsc 36 (unchanged —
  no api/ files touched).
- **Verified in-browser at 375px, both branches of the condition:** demo
  (Health "connected") → no nudge on Today / Yesterday / Aug 15, all three
  uniform at 150px (was 181px on past days with the nudge); web without demo
  (`available === false`) with a complete BMR profile → nudge still present on
  today AND on a past day. So the fix suppresses the false positive without
  losing the real prompt.
- **Coordination — Dispatch:** your TRIAGE #3 is done; items #1 (Activity header
  summing 0) and #2 (Out missing "+ N active" despite a real run) are still
  open and still yours. Also still open, and mine to note: past-day `active`
  doesn't subtract ignored workouts, because `applyWorkoutAdjustment` in
  `useEnergyData` only adjusts today.

### 2026-08-17 00:38 EDT — Claude Code [Opus] — Diary summary card on every day + ~40% shorter
- **What (Joe):** (1) The Energy Balance card showed **only on Today**; it now
  renders for Yesterday and any past day you scroll to. (2) Compacted it —
  **251px → 148px** at 375px wide (measured in the browser, same demo data,
  before vs after), with no information removed.
- **Why it was today-only:** nothing data-side, just the slice. The card always
  did `days.slice(-RANGE_DAYS[range])`, i.e. the TAIL of the window, and
  `DayView` gated it behind `isCurrent`. But `useEnergyData(30)` already fetches
  a trailing **30-day** series with per-day consumed/macros/active/basal — every
  past day's numbers were sitting in memory, unrendered. So this costs **zero**
  extra requests.
- **How:**
  - `EnergyBalanceCard` takes optional `day` (local YYYY-MM-DD) + `dayLabel`
    ("Today"/"Yesterday"/"Jun 12", reusing Diary's existing `formatNavLabel`).
    Day view selects `days.find(d => d.day === day)`; week/month keep the
    trailing slice unchanged.
  - **Weight is now as-of the viewed day** — `currentWeight` is the latest
    reading ≤ the window end, not the newest overall, so a past day no longer
    shows today's weigh-in. For today/week/month this is a no-op.
  - Beyond the 30-day window the card **returns null** rather than rendering a
    row of dashes; the Diary spacer is `[&:empty]:hidden` so no orphan gap.
  - Compaction (same info, fewer rows): the day/logged-days subtitle and the
    "Out: N basal + M active" line **merge into one** context line; macros and
    weight **share one row** (dropping the weight block's divider + padding);
    `p-4`→`p-3`, metric boxes `px-2.5 py-2`→`px-2 py-1.5` and `text-lg`→
    `text-base`; the 2-line Apple-Health nudge is now one line.
- **Files/area:** `src/components/EnergyBalanceCard.tsx`, `src/pages/Diary.tsx`.
  **`src/lib/health/*` untouched.**
- **Status:** **shipped to main** (merged from `feat/diary-summary-all-days`).
  `tsc -b` clean, build clean, tests green, lint unchanged (2
  pre-existing `react-hooks/set-state-in-effect` errors in `EntryDetailModal`
  + `Chat.tsx`, neither touched). Verified in the browser preview at 375px
  across Today / Yesterday / Sat Aug 15 / 35-days-back / week / month.
- **Coordination — for Dispatch:** ⚠ `EnergyBalanceCard` is on your In-flight
  row. The change is presentational + a new optional prop; **no health-lib
  logic changed**, so Whoop active energy still flows through the same `active`
  field with no card change. Two known limits I deliberately did NOT fix
  because they're yours / parked:
  1. `applyWorkoutAdjustment` (in `useEnergyData`) only subtracts ignored
     workouts from **today's** active — a past day shows raw Apple Health
     active. Fixing it means fetching workouts per viewed day.
  2. **Your 07-15 TRIAGE item #3** ("card shows the disconnected caption though
     Health IS connected") is now **more visible**: the caption keys off
     `hasActive`, so it appears on any past day with zero active energy (i.e.
     every rest day), not just today. One-line fix using `useEnergyData`'s
     `connected` flag — left alone pending Joe's greenlight, as you flagged.

### 2026-08-16 06:57 UTC — Claude Code [Fable] — Health backfill: full history + live progress
- **What:** The repair action in Settings → Apple Health is now a true
  backfill — "Sync full history" reconciles every day from the **earliest
  diary entry** (was: fixed 365-day window), with a floor of a year and a
  3-year cap against corrupt timestamps. Long runs (≥15 days) stream per-day
  progress events; the panel shows a `done/total` counter instead of a bare
  spinner.
- **Why:** Joe asked for a backfill option; the year cap would have silently
  stranded anything older, and a few hundred silent native round trips looked
  like a hang.
- **Detail:** `backfillDays()` (pure, tested) plans the span;
  `backfillHistory()` finds the earliest entry then force-enqueues.
  Intermediate progress goes out on `HEALTH_SYNC_EVENT` with `running: true`
  and is never stored as the last summary.
- **Files/area:** `src/lib/health/nutrition-sync.ts` + test,
  `sync-engine.ts`, `HealthPanel.tsx`, `docs/APPLE_HEALTH_INTEGRATION.md`.
- **Status:** shipped to main. 431 tests green; lint unchanged.
- **Coordination:** `BACKFILL_WINDOW_DAYS` export is gone from sync-engine
  (replaced by `BACKFILL_FLOOR_DAYS`/`BACKFILL_MAX_DAYS` in nutrition-sync).
  Web-layer only — no native rebuild; still requires the ≥1.0.22 shell.

### 2026-08-16 06:54 UTC — Claude Code [Fable] — Settings → "Export all data" (CSV via share sheet)
- **What:** New row in Settings → App: one tap fetches the full diary history
  and delivers two CSVs — daily totals and per-entry detail — through the OS
  share sheet, with an `<a download>` fallback off-iOS.
- **Why:** Joe wanted his data as a spreadsheet without running the
  `export:nutrition` node script; "I'll just spit it out from there."
- **Detail:** `src/lib/export-data.ts` holds the logic (CSV building, local-day
  bucketing via `entryLocalDate`, UTF-8 BOM for Excel); the multi-file share
  mirrors `shareBlobAsFile` from the #140 Diary image export — the one
  file-out path proven inside the WKWebView shell. User-cancel (AbortError)
  counts as delivered. Entries CSV includes Title/Description (it's "all
  data"); the script variant stays description-free.
- **Files/area:** `src/lib/export-data.ts` + tests (new),
  `src/components/ExportDataButton.tsx` (new), `src/pages/Settings.tsx`.
- **Status:** shipped to main.
- **Coordination:** Pure web-layer — no native rebuild needed; reaches iOS on
  next launch via server.url. No overlap with the health surfaces.

### 2026-08-16 06:45 UTC — Claude Code [Opus] — Health sync merged to main; nutrition CSV export script
- **What:** Fast-forwarded the Apple Health sync overhaul to `main`
  (`f5c585b..09b245f`) at Joe's request. Added `scripts/export-nutrition.mjs`
  (`npm run export:nutrition`) — read-only CSV export of nutrition history.
- **Why:** Joe asked for a spreadsheet of date-vs-nutrition across all history.
- **Detail:** Writes `nutrition-daily.csv` (one row per local day: kcal +
  macros + entry count) and `nutrition-entries.csv` (per entry, no
  descriptions). Pages PostgREST 1000 at a time, and buckets by **local** day
  using the same UTC-shift rule as `entryLocalDate` — `--tz` overrides the
  offset, which matters for anything logged late evening.
- **Files/area:** `scripts/export-nutrition.mjs` (new), `package.json`.
- **Status:** shipped to main.
- **Coordination:** The health-sync entry below is now on main, not a branch —
  **it needs a native iOS rebuild + OTA reinstall before meal sync does
  anything**, and `SCOPE_VERSION` is 3 so users get one re-auth prompt. The
  Swift has still never been compiled; the CI iOS build is the first real
  check of it.

### 2026-08-16 06:37 UTC — Claude Code [Opus] — Apple Health nutrition push: append-only → day reconciliation
- **What (Joe: "has it been pushing all data into Apple Health appropriately"):**
  No, it had not. Audit found the push side was a manual button and little
  else. Replaced it with an automatic, self-healing day-reconciliation sync.
- **The four real bugs:**
  1. **Nothing pushed automatically.** `writeNutrition` had exactly one caller
     — the Settings Sync button. The design doc's "push on entry save" trigger
     was never built, so meals only reached Health if Joe tapped Sync.
  2. **Only today's entries were ever eligible** (`from: localDate(), to:
     localDate()`), with no backfill — anything logged on a previous day, or on
     the web, was missed permanently.
  3. **Every sync duplicated.** `FoodEntries."SyncedToHealthAt"` exists in the
     migration but **no code ever read or wrote it**, and the native side had
     no dedupe (`ct_entry_id` was inert metadata; there was no
     `HKMetadataKeySyncIdentifier`). Each tap re-pushed the whole day. The doc's
     claim that "HealthKit's own dedupe on (source, type, time, value)" was a
     second line of defense is **false** — HealthKit stores identical samples
     happily. Edits and deletes never propagated at all.
  4. **Carb-only / fat-only entries silently dropped** — the filter tested
     `Calories > 0 || Protein_g > 0` only.
- **Design:** the sync primitive is now `reconcileNutrition(start, end,
  samples)` in `HealthPlugin.swift` — "make this range match this set". Samples
  carry `ct_entry_id` + `ct_hash` (macro/time fingerprint); a reconcile keeps
  matching ones, deletes the rest, writes what's new, all scoped to
  `HKSource.default()` so it can never touch another app's data. This is
  idempotent, propagates edits/deletes, and **cleans up the existing duplicates**
  on first run over a day.
- **Triggers:** `ct:entries-changed` now carries `detail.days` (the days that
  actually changed, incl. **both** sides of a re-timed meal), so every mutation
  path — AI chat tools, saved meals, Diary delete — drives a sync. Plus a
  7-day sweep on launch/resume (catches web-logged entries) and manual
  30-day / 365-day actions in Settings.
- **Deliberate decision — no DB round trip:** I did **not** wire up
  `SyncedToHealthAt`. A server flag can't describe what a given device's
  HealthKit holds (breaks on reinstall, on Health-app deletions, on "written
  then edited"). Asking HealthKit directly is self-healing. The column stays as
  an unused no-op. **If you were planning to use it, don't — see the doc.**
- **Two fixes outside the health module, both load-bearing:**
  - `Diary.handleDelete` only updated React state, never the shared cache — so
    the widget (#144) *and* any cache consumer kept counting deleted meals until
    the next fetch. Now calls `mergeIntoCache`.
  - `mergeIntoCache` grew `alsoChanged` (authoritative before-snapshots) and
    `quiet` (list_entries is a read, not a change).
- **Files/area:** `src/lib/health/nutrition-sync.ts` + `sync-engine.ts` (new),
  `health/index.ts`, `ios/App/App/HealthPlugin.swift`, `Info.plist`,
  `src/lib/diary-cache.ts`, `HealthPanel.tsx`, `NativeBridges.tsx`,
  `Diary.tsx`, `docs/APPLE_HEALTH_INTEGRATION.md`,
  `docs/HEALTH_SCOPE_VERSIONING.md`.
- **Status:** on branch `claude/apple-health-sync-overhaul`. 413 tests green
  (42 new), `tsc -b` + vite build clean, lint unchanged (2 pre-existing errors
  in `Chat.tsx` / `EntryDetailModal.tsx`, untouched). **Swift is unverified —
  no macOS toolchain here; it needs the CI iOS build.**
- **Coordination:**
  - **`SCOPE_VERSION` 2 → 3.** Reconciling requires *reading back* our own
    dietary samples, and write permission alone doesn't make them queryable.
    Existing users get one re-prompt on next cold start. `NSHealthShareUsage
    Description` updated to match.
  - **Needs a native rebuild + OTA reinstall to work at all** — the reconcile
    method is new Swift. Until Joe reinstalls, the engine detects the old shell
    (`isUnimplementedError`) and **refuses to write**, showing "Reinstall the
    iOS app" instead. That's deliberate: falling back to the old append path
    would keep duplicating his health record.
  - I stayed out of the read/energy side entirely — `useEnergyData`,
    `energy-balance.ts`, `EnergyBalanceCard`, workouts are untouched.

### 2026-08-01 19:49 EDT — Claude Code [Opus] — Day comprehension: stamp every user turn, age-cap verbatim history, local clocks in entry context
- **What (Joe: "went a week without messaging, said 'for breakfast I had an egg
  sandwich', and it answered 'but today you already had HUEL for breakfast'" —
  the HUEL was from his last active day, 8 days earlier).** Four independent
  defects, all in the "which day is this?" path; the #16 day-marker system was
  present but every one of its guarantees leaked.
- **ROOT CAUSES:**
  1. **The current turn was the ONE message with no date on it.**
     `annotateNewDayMarkers` stamps history, then the handler pops trailing
     user rows and re-appends `body.message` **raw** — discarding the stamped
     copy. Since the documented rule is "no marker ⇒ same day as the marker
     above", the transcript positively *asserted* today's message happened on
     2026-07-24, adjacent to the HUEL. Worse than no signal.
  2. **Compaction could strip every marker.** Markers sat only on each day's
     FIRST user message; `maybeCompact` keeps the last 6 user turns, so a
     window starting mid-day was entirely dateless — the exact pre-#16 state.
  3. **History was capped by turn count, never by age.** Six turns from 8 days
     ago occupy the same conversational slot as six from an hour ago.
  4. **`formatEntryLine` printed UTC clocks** (`toISOString().slice(11,16)`)
     into a block captioned "Today's entries" — an 08:00 EDT breakfast rendered
     "12:00", a 20:00 dinner "00:00" (the NEXT day's clock). Meal-of-day
     reasoning, duplicate detection, and especially the CLEANUP rule (flags
     entries stamped after the current local time as AI-invented) all ran on
     wrong numbers — every evening entry looked like a phantom.
- **Fix:**
  1. `annotateNewDayMarkers` stamps **every** user message —
     `[New day: Wednesday 2026-07-01, 08:14 local]` for a day opener,
     `[Wednesday 2026-07-01, 12:40 local]` otherwise. The load-bearing
     invariant is deleted rather than re-patched: an undated user message
     can't exist, so it can't be misattributed. ~10 tokens × ≤6 retained turns.
     Optional `meta` out-param carries each message's local day forward
     (keyed by object identity, which survives the compaction slice).
  2. New `markCurrentTurn()` stamps a **copy** of the appended turn
     (`body.message` stays marker-free for the persist path + client echo).
  3. New `staleHistorySplit()` + `maybeCompact(messages, staleFloor)` —
     verbatim context is now age-capped at `VERBATIM_HISTORY_DAYS = 2` (today
     + yesterday, so "same as yesterday" still resolves). Older turns survive
     only as DATE-STAMPED prose in the summary. Split is clamped to
     `length - 1` so a fully-stale thread can never yield an empty
     conversation.
  4. `formatEntryLine(e, offsetMinutes)` renders the user's local clock;
     `list_entries` now returns `local_date` + `local_time` per row and its
     description says to group by `local_date`, not the raw UTC `DateTime`.
  5. Prompt: DAY MARKERS section rewritten (multi-day gaps, "the last user
     message is TODAY", "two consecutive messages can be a week apart");
     DAY BOUNDARY notice now bans "you already had X today" unless X is in
     [Today's entries]; duplicate detection explicitly scoped to
     [Today's entries], never the transcript; summary block relabelled as
     history; summarizer forbidden from writing "today"/"yesterday".
  6. `buildTemporalContext(rows, iso, currentTurnPersisted)` — a `continuation`
     auto-fire (#134) isn't persisted, so the old unconditional skip-one
     compared against the wrong (one-too-old) message.
  7. `stripDayMarkers()` keeps markers out of the #88/#97 save guardrail's
     view of "what the user actually said" and out of the #105 length check.
  8. Bonus: added the missing `continuation?: boolean` to the request-body
     type — a pre-existing latent api/ error (that field was already read at
     two call sites, untyped).
- **Files/area:** `api/chat.ts`, `api/_lib/tools.ts`, `api/_lib/time.ts`
  (new `entryLocalTime`, server-only — the client uses `toLocaleTimeString`),
  tests in `api/chat.test.ts` + `api/_lib/tools.test.ts`.
- **Status:** **shipped to main** (merged from `fix/chat-date-day-separation`).
  `tsc -b` clean, `npm run build` clean,
  **386 tests green** (366 + 20 new). Standalone api tsc: **36 errors vs 37 on
  main** — zero new, one pre-existing fixed (the `continuation` field). Lint:
  2 errors, both pre-existing in `src/pages/Chat.tsx` (untouched).
- **Coordination — for Dispatch:** BASE_SYSTEM **and** the `list_entries` tool
  description both changed → one-time prompt-cache invalidation on BOTH
  cacheable blocks (system prefix + tools array), not just the system one.
  `annotateNewDayMarkers` gained a 3rd param and now stamps every user row —
  if you touch history assembly, keep markers user-row-only, prefix-style, and
  deterministic (fixed English weekday table, no `toLocaleDateString`).
  `maybeCompact` gained a 2nd param. `formatEntryLine` gained an
  `offsetMinutes` param defaulting to 0 (UTC) — **always pass the real
  offset**; the default exists only so an un-migrated caller compiles.
  `list_entries` results now carry extra `local_date`/`local_time` fields
  (additive; existing consumers ignore them).
  Node.js LTS was installed on Joe's machine (winget) to run the toolchain —
  `node_modules/` is now populated.

### 2026-07-17 14:59 EDT — Claude Dispatch [Opus] — HOTFIX: meals logging as "0 kcal / snack" — escaped-quote tool-call JSON
- **What (Joe: "AI is not parsing json… meals pushed to snacks and registering
  as zero cal"):** Meals were persisting with **Meal/Calories/all macros =
  NULL** (only Title + a garbled Description survived); the UI renders null-Meal
  in the Snack bucket and null-Calories as 0.
- **ROOT CAUSE (confirmed against prod ChatHistory #1231/#1235, FoodEntries
  #233/#235/#236):** the model (Tier-1 **Haiku 4.5** — NOT Gemini; Joe's
  Gemini-protocol hunch didn't apply) intermittently emits the **closing quote
  of the `description` value as an escaped `\"`** instead of a plain `"`. That
  escape swallows the entire rest of the arguments object — `meal`, `calories`,
  every macro, `citations` — INTO the description string. `JSON.parse` still
  succeeds (structurally valid JSON), so no error fires, but the parsed object
  has only `{ title, description }`. `normalizeArgs` then wrote a null-macro
  row. The Huel shake "worked" only because a later "two scoops" **update**
  happened to reparse cleanly and backfilled its calories.
- **Fix (all in `executeTool`, the single write choke point):**
  1. `repairSwallowedEntryArgs()` — deterministic **salvage**: the swallowed
     fields sit verbatim in `description` after the un-escape, so it splits at
     the first `", "<field>":` boundary and re-parses the tail. Verified it
     reconstructs the exact macros the model computed on all 3 real prod cases
     (Publix 660/30/24/49, Tattooed Chef 560/18/68/20, Huel 330/29/18/12).
  2. `saveEntryFieldErrors()` — **strict required-field validation**. If salvage
     still can't produce a valid meal + numeric macros, the save is **rejected**
     with a model-directed retry instruction — **never** a silent 0-kcal/snack
     row (Joe's explicit guardrail). Applied to save_food_entry (reject) +
     save_food_entries (per-entry fail); salvage also wired into
     update_food_entry/entries (no-op unless the signature is present).
- **Files/area:** `api/_lib/tools.ts` (helpers + 4 branch edits),
  `api/_lib/tools.test.ts` (+11 tests). **Standalone api tsc: zero NEW errors**
  (the 24 `ToolContext.auth` errors are the known pre-existing latent set).
  `tsc -b` clean, **366 tests green**.
- **Status:** branch `hotfix/meal-json-parsing-regression` → PR → merge → deploy
  → prod smoke test.
- **Coordination:** touches ONLY `api/_lib/tools.ts` — no overlap with the
  Apple Health / diary surfaces. Joe's 3 zeroed rows (#233, #235, #236) are
  **NOT yet touched** — awaiting his go-ahead to repair/re-log them. The 3
  Apple-Health display bugs in the 07-15 TRIAGE note are a separate track (not
  mine).

### 2026-07-15 21:28 EDT — Claude Dispatch — Activity row layout: name no longer truncates
- **What (Joe: "workout name is cut off"):** The workout name was squeezed to
  "Ru…" by the sources pill + duration + kcal all sharing line 1. Restructured
  the row: **line 1 = time · name (owns the row) · kcal**; **line 2 (meta) =
  duration · sources pill · dedup summary**, wrapping on narrow screens. Time +
  kcal are now `shrink-0` (content-width, no fixed `w-16`), so the name's
  `flex-1` gets the whole middle.
- **Scope:** only the row layout — Energy card, section header, meals, gestures,
  and the ignore/12hr behavior all untouched.
- **Files/area:** `src/components/ActivitySection.tsx` only. tsc/lint clean.
- **Status:** PR #28 merged. Follow-up (PR #29): prod DOM check at 375px showed
  the longest test name ("Traditional Strength Training") still clipped by 2px,
  so line-1 gap `gap-2.5`→`gap-2` reclaimed 4px to the flex-1 name — now fits.
  "Running" (Joe's actual case) was already full.

- **⚠ TRIAGE (NOT fixed — awaiting Joe's greenlight):** same screenshot shows a
  likely compound bug where the "active energy is present" branch isn't firing
  even though Apple Health is connected with a real run:
  1. Activity header shows **0 kcal** while a counted 301-kcal run is listed —
     section total not summing.
  2. Energy card **Out shows "1991 basal" with no "+ N active"** despite the
     301-kcal run.
  3. Card shows the **disconnected caption** ("Connect Apple Health…") though
     Health IS connected.
  Hypothesis: `totalActive` (day active energy) is coming back 0/empty on device
  while discrete workouts read fine — so `contributing` (total − ignored) floors
  at 0 and `hasActive` is false. Worth a compound investigation
  (`useEnergyData` active pull + `buildWorkoutModel.contributing` vs the
  workout kcal) once Joe greenlights. Recorded so it isn't lost.

### 2026-07-13 08:27 EDT — Claude Dispatch — Workout polish: ignore = grey-in-place + 12hr times
- **What (Joe):** (1) Ignoring a workout now **greys the row in place** (opacity
  + muted text + strikethrough kcal + an "Ignored" chip) instead of hiding it to
  a collapsed section — swipe-left again reveals a green **Restore**. Removed the
  "Ignored (N)" collapse entirely. Same for cluster rows. (2) Workout times now
  render **12hr** (`7:23 AM`) via `hour:'numeric', hour12:true`.
- **State model unchanged:** still the `userIgnored` set + `ignored_reason`
  (`buildWorkoutModel`) — only the render changed. `useWorkouts` now returns ALL
  clusters (ignored flagged) in start order rather than splitting them.
- **Meals untouched:** Diary meal rows use their own `formatTime` (not shared)
  and already render 12hr in-locale — left alone per no-scope-creep.
- **Files/area:** `src/components/ActivitySection.tsx` (render rewrite),
  `src/lib/health/useWorkouts.ts` (return all clusters). tsc/lint clean, 70
  health tests green.
- **Status:** branch `polish/workout-ignore-grey-and-12hr` → PR → merging.
- **Coordination:** none; isolated to the Diary Activity section render.

### 2026-07-13 08:21 EDT — Claude Dispatch — Scope-version auto-heal (fixes the stranded-workout-read class)
- **What:** Systemic fix for "adding a HealthKit scope never re-prompts existing
  users" (the root cause of Joe's Watch run staying ambient). Added
  `SCOPE_VERSION = 2` (`index.ts`, next to READ/WRITE_METRICS), a per-user
  `health.authScopeVersion` (`connection.ts`), and a pure, injected
  `runScopeMigration`. On `HealthPanel` mount, a connected on-device user whose
  acked version trails re-runs `requestAuthorization` **once** then persists the
  version. HealthKit only surfaces *undetermined* types → already-granted users
  see no sheet; only the missing scope prompts. Added a manual **"Refresh Apple
  Health permissions"** row (connected only) as a self-serve hatch, and
  `docs/HEALTH_SCOPE_VERSIONING.md` (the "bump SCOPE_VERSION, done" playbook).
- **Why:** existing users authorized pre-`workoutType`; the only re-request path
  (Connect button) is hidden once connected, so they never got asked. This
  auto-heals everyone on next cold start — **web-layer only, ships via Vercel,
  NO native rebuild** (the bridge method already exists in build 21).
- **Files/area:** `src/lib/health/index.ts`, `src/lib/health/connection.ts`,
  `src/components/HealthPanel.tsx`, new `src/lib/health/scope-migration.test.ts`
  (+8 tests), new `docs/HEALTH_SCOPE_VERSIONING.md`.
- **Status:** branch `feat/health-scope-version-autoheal` → PR → merging.
  tsc clean, 70 health tests green, lint clean.
- **Coordination:** **To add any future HealthKit scope: add to
  READ/WRITE_METRICS + bump `SCOPE_VERSION`. That's the whole migration.** Joe's
  Disconnect→Connect remedy is still valid until his app cold-starts on this
  deploy, after which the auto-heal handles it.

### 2026-07-12 22:26 EDT — Claude Dispatch — Label: "Sync now" → "Sync" (Apple Health panel)
- **What:** Renamed the Apple Health panel button label `Sync now` → `Sync`
  (`HealthPanel.tsx:241`) per Joe (visual). Updated the one doc reference to that
  button (`APPLE_HEALTH_INTEGRATION.md`). Label text only — icon, handler,
  `syncNow` function name, position untouched. No tests referenced the literal.
- **Status:** branch `polish/apple-health-sync-label` → PR → merging.
- **Coordination:** none; isolated cosmetic change. Scope-version auth fix still
  **not** shipped (awaiting Joe's greenlight).

### 2026-07-12 22:22 EDT — Claude Dispatch — ROOT CAUSE: workout read never re-requested (stale "connected" flag), NOT a build problem
- **What:** Joe on 1.0.21 sees only 3 read scopes in iOS Health (Active,
  Resting/Basal, Weight) — **Workouts absent** — so the run stays ambient.
  Traced it to ground: **the build is fine; the app never re-asks iOS for the
  new scope.**
- **Evidence (definitive):**
  - `git show 150f5f9:HealthPlugin.swift` (the exact commit CI built as 1.0.21)
    **contains** `readTypes.insert(HKObjectType.workoutType())` at line 94.
    Added in `f21a909` (PR #18), which **is an ancestor of 150f5f9**. Build 21
    == main HEAD for these lines. So the shipped IPA *does* request workoutType.
  - `requestAuthorization` (the ONLY thing that adds workoutType to iOS's scope
    list) is called from **exactly one place**: `HealthPanel.connect()` → the
    "Connect Apple Health" button. There is **no** auto/first-run/relaunch
    re-request.
  - That button only renders when `!connected`, and
    `connected = isHealthConnected() || anyWriteGranted`.
    `isHealthConnected()` = `localStorage['health.connected.v1']==='1'`, set on
    his EARLIER connect and **preserved across the in-place app update** (same
    WKWebView origin). So on 1.0.21 the app shows "Sync/Disconnect", never the
    Connect button → `requestAuthorization` (with workoutType) is **never
    called** → iOS never lists Workouts.
  - Fingerprint proof: the 3 scopes Joe sees == `READ_METRICS`
    (`weight/activeEnergy/basalEnergy`; basalEnergy→`.basalEnergyBurned`="Resting
    Energy"). That's the signature of a **pre-workoutType** auth call that was
    never refreshed.
- **Class of bug:** adding a new HealthKit read scope does NOT re-prompt
  already-authorized users — they're stranded, because the only re-request path
  is hidden once connected. Will recur on every future scope addition.
- **Joe's remedy NOW (no new build):** Settings → Apple Health → **Disconnect**
  (clears the flag) → **Connect Apple Health** → enable **Workouts** in the iOS
  sheet → reopen/refresh. Requires he's actually on build 21 (confirm via
  Diagnostics "App build 1.0.21").
- **Permanent fix (proposed, NOT implemented — awaiting Joe):** a scope-version
  gate — store `health.authScopeVersion`; on mount, if stored < current, call
  `requestAuthorization()` once (harmless: iOS only prompts for undetermined
  types) and bump it; plus a manual "Refresh Apple Health permissions" row in
  the connected state. **Ships via Vercel (web layer) — NO native rebuild**
  (the native method already exists in build 21).
- **Files/area:** none changed. Evidence in `HealthPlugin.swift`,
  `HealthPanel.tsx`, `connection.ts`, `index.ts`, `ios-build.yml`, version.json.
- **Status:** diagnosed; fix proposed, not shipped.
- **Coordination:** if building the fix, it's web-only (`HealthPanel.tsx` +
  `connection.ts` scope-version helper) — coordinate to avoid overlap.

### 2026-07-12 22:09 EDT — Claude Dispatch — FINDING: no in-app native-update mechanism exists (design gap, not a bug)
- **What:** Joe expected in-app updates ("we have CI/CD that updates from
  within the app"); asked why he wasn't prompted for native 1.0.21.
  Investigated (read-only). **Definitive: there is NO in-app native-shell
  update check.** Nothing fetches `/ios/version.json` to compare against the
  running build. The only affordances are **static `<a href="/ios/">`** links:
  Settings → "Check for iOS updates" (`Settings.tsx:478`) and HealthPanel's
  "Install/Reinstall the iOS app" (`HealthPanel.tsx:148,206`). No banner, no
  push, no notification, no version compare.
- **Nuance that explains Joe's mental model:** the **WEB** layer DOES
  auto-update (vite-plugin-pwa `autoUpdate`, applied on cold-start) — that's how
  ~all features ship. Only the **native shell** (plugins) needs a manual Safari
  sideload from `/ios/`. Joe reasonably generalized "updates just arrive" to the
  shell too. `App.getInfo()` is already used (HealthPanel diagnostics) so the
  app KNOWS its build — it just never compares it to the published one.
- **CI/CD reality:** `ios-build.yml` only **publishes the artifact**
  (app.ipa/manifest.plist/version.json → `public/ios/` → Vercel). No app
  notification channel. Its header comment states the intended flow verbatim:
  "iPhone Safari visits /ios/ and taps Install." So "OTA" here = over-the-air
  *sideload* (no cable), NOT auto-update. **Manual was the documented intent;
  the Settings label "Check for iOS updates" over-promises.**
- **iOS constraint:** an ad-hoc app CANNOT silently self-install an IPA. The
  most seamless achievable is an in-app "Update available → Install" that opens
  the `itms-services://…manifest.plist` URL → iOS's system install dialog. Full
  silent auto-update is only via the App Store; TestFlight (not configured)
  would give a "TestFlight notifies you" flow, still not in-our-app.
- **Severity:** medium. Native updates are infrequent (only on `ios/**`
  changes), but the lack of any signal has now caused real confusion twice
  (unaware of build 21 → blank card + missing run both traced to shell
  staleness).
- **Recommendation (NOT built — read-only task):** add a small in-app native
  update check — fetch `/ios/version.json`, compare to `App.getInfo().build`,
  and when newer show an in-app row/banner "Update available (1.0.21) → Install"
  that opens the `itms-services` manifest URL. Removes the "open Safari, find
  /ios/" friction; one tap → system install. Awaiting Joe's go-ahead.
- **Files/area:** none touched. Evidence: `Settings.tsx`, `HealthPanel.tsx`,
  `ios-build.yml`, `public/ios/index.html`, `vite.config.ts` (PWA).
- **Status:** finding logged; no code change.
- **Coordination:** if either agent builds this, it's UI + a tiny version-check
  hook — coordinate so we don't both do it. Pairs with the earlier "no update
  discoverability" gap in `docs/CURRENT_STATE_AUDIT_2026-07-11.md` §6.

### 2026-07-12 21:51 EDT — Claude Dispatch — HOTFIX: readWorkouts blanked the Energy Balance card (PR #24) — interrupted the audit
- **What:** Joe: "Calories in or out are not showing in today's diary." The whole
  Energy Balance card rendered blank (In/Out/Deficit all "—") on his phone.
  **Interrupted the current-state audit to ship this**; audit doc was already
  on main (`docs/CURRENT_STATE_AUDIT_2026-07-11.md`).
- **Root cause:** regression from **PR #18's WEB deploy hitting Joe's OLDER
  native shell**. `health.readWorkouts` propagated native errors, and shells
  **< build 1.0.21** don't implement the method (shipped in build 21) → bridge
  rejects "not implemented". In `useEnergyData.load()` the `readWorkouts` call
  was the **one health call not in try/catch** → it threw before
  `setDays()`/`setWeightSeries()`/`setLoading(false)` → `days` stayed `[]` →
  card blank. **Web was unaffected** (readWorkouts isn't called when Health is
  unavailable), so it passed web testing but broke on-device. This is a live
  instance of the audit's **gap #1** (web-shipped code calling native
  capability an older shell lacks). TZ-today hypothesis **ruled out** — prod
  correctly resolved today=2026-07-12 and showed Joe's real 1840 kcal In.
- **Fix (`src/lib/health/index.ts`):** `health.readWorkouts` now degrades to
  `[]` on any native error (matches the `isAvailable`/`getWriteStatus`
  defensive pattern). Restores the card on next web load — **no reinstall
  needed**; also hardens the Diary Activity section (same call).
- **Status:** **PR #24 MERGED** (`2671e57`); web deployed (bundle
  `index-CmZSK1Zq.js`). Verified on prod: card renders **In 1840 · Out 1779 ·
  Deficit −61** with a profile present, zero console errors. tsc clean, 62
  health tests green.
- **Coordination:** any NEW native plugin method called from web code must be
  wrapped so an older shell that lacks it degrades gracefully — never let it
  reject into a render path. Same rule as the web-stub policy, but for
  version-skewed *native* shells.

### 2026-07-11 19:30 EDT — Claude Dispatch — Full current-state audit (no code changed)
- **What:** Joe corrected the record — **Apple Health IS connected, weight IS
  pulling in fine.** Ran a from-scratch ground-truth audit (live prod DB, live
  web bundle, git/gh, repo files) and wrote
  `docs/CURRENT_STATE_AUDIT_2026-07-11.md`. No assumptions.
- **Key truths established:**
  - Joe's report is fully consistent — connect/weight read HealthKit **live
    on-device** and never touched Supabase. My earlier "migrations never
    applied" finding was true about the *tables* but was **never the cause of
    any user-visible symptom**. Recording that correction here.
  - **Top gap:** `readWorkouts` exists **only in native build 1.0.21** (built
    today 19:05 EDT). Earlier builds read weight but have zero workout
    capability → deployed workout UI has no data until Joe re-sideloads 1.0.21.
  - All 4 health tables exist but **0 rows** — no sync engine writes them yet.
  - **Second silent bug swept up today:** the 07-06 model-attribution migration
    (Claude Code's PR #20) was *also* unapplied — chat rows wrote NULL
    Model/Tier/CacheCreation for ~5 days. Now applied; forward-correct.
  - Whoop = **not built** (branch + doc only, no API/table).
  - `schema_migrations` now tracks 4 files (all applied today).
- **Files/area:** `docs/CURRENT_STATE_AUDIT_2026-07-11.md` (new), this entry.
  **No code touched.**
- **Status:** committed to main.
- **Coordination:** See the audit doc's §6 "biggest gaps." Action items for Joe:
  (1) install `/ios/` build **1.0.21**, confirm Settings shows it; (2) add the
  two GitHub secrets to activate auto-migrate; (3) understand AH is
  live-read-only today (no persistence/history/Whoop yet).

### 2026-07-11 19:22 EDT — Claude Dispatch — Health migrations applied to prod + auto-migrate workflow
- **What:** Found the two health migrations (`2026-06-24-health-integration`,
  `2026-07-05-health-workouts`) had **NEVER been applied to prod** — the
  `WeightSamples` / `EnergyDaily` / `HealthWorkouts` / `HealthSyncLog` tables
  and `FoodEntries.SyncedToHealthAt` did not exist. Applied both directly via
  the pooler; verified all 4 tables + column + `owner_only` RLS present and
  served by PostgREST (HTTP 200). Then built a **durable auto-migrate path** so
  this never recurs: `scripts/migrations/apply-pending.mjs` (tracks applied
  files in `public.schema_migrations`, runs only pending, idempotent) +
  `.github/workflows/db-migrate.yml` (runs it on merge to main).
- **Why (Joe: "haven't done a single task in Supabase — do I need to migrate?"):**
  Root cause of "Apple Health persistence never worked": no migration
  automation existed and no one ran the SQL. **Important honesty note:** this
  fixes the *persistence layer* (Phase-4 sync destination), NOT the visible
  "AH shows nothing" symptom — the current app reads HealthKit **live
  on-device** and stores ignore-state in localStorage; nothing reads/writes
  these tables yet. The visible symptom is still the **native Connect /
  permissions** path (unconfirmed on Joe's phone).
- **Files/area:** `scripts/migrations/apply-pending.mjs` (new),
  `.github/workflows/db-migrate.yml` (new), `scripts/migrations/README.md`.
  DB: prod schema now has the 4 health tables + baseline `schema_migrations`
  (4 files recorded).
- **Status:** applied to prod; runner + workflow on branch
  `feat/diary-workout-itemization` (committing now).
- **Coordination:**
  - **New migration convention (both agents):** drop a `YYYY-MM-DD-<slug>.sql`,
    write it **idempotent**, merge to main → it auto-applies. Don't hand-run
    SQL in the dashboard anymore.
  - **One-time GitHub setup Joe must do** (a *GitHub* task, not Supabase): add
    repo secrets `SUPABASE_URL` + `SUPABASE_PROJECT_PASSWORD`. Until then the
    workflow no-ops with a message; migrations still apply when an agent runs
    `apply-pending.mjs` locally.
  - `2026-06-25-storage-attachments-rls.sql` is **intentionally NOT
    auto-applied** (manual-skip) — it flips on global storage RLS; apply
    deliberately when JWT auth is enabled (else photos 403). Still latent.

### 2026-07-11 19:07 EDT — Claude Dispatch — Shipped workouts (PR #18 → main) + OTA diagnosis
- **What:** Merged PR #18 (workout itemization + duplicate handling) to main
  (`150f5f9`). Web deploy verified live. The merge touched `HealthPlugin.swift`
  (ios/**), which **triggered a new native OTA build** — `1.0.21` (build 21) is
  now at `/ios/` (the first native build since 06-25 / build 20), including the
  `readWorkouts` plugin.
- **Why (Joe: "not seeing workouts / no app update in a while"):**
  1. The workout code was an **unmerged draft** — not deployed. (Now fixed.)
  2. **Web updates are silent** — vite-plugin-pwa `registerType:'autoUpdate'`
     swaps the SW in the background but the running page keeps the old bundle
     until a **cold start / reload**. If Joe backgrounds (not force-quits) the
     app he stays on a stale bundle → new features don't load. Fix: Settings →
     "Reload to update", or force-quit + reopen.
  3. **Native shell** only rebuilds on `ios/**` pushes to main; none merged
     between 06-25 and now → no native update "in a while." Now build 21.
  4. **There is NO automatic native-update prompt** — no in-app fetch of
     `/ios/version.json`; the only path is the manual "Check for iOS updates"
     link in Settings → `/ios/`. (Follow-up candidate: an auto "new build
     available" check.)
  5. The "What's new" popup (`WhatsNewAutoLauncher`) fires only on a SHA change
     (needs cold-start) AND only if the changelog (fixed DevNotes, sev≥medium,
     ≤60d) has new entries — health work didn't create qualifying DevNotes, so no
     popup even after reload, though features still load.
- **Files/area:** none (merge + ops). Diagnosis from `vite.config.ts` (PWA),
  `WhatsNewAutoLauncher.tsx`, `ios-build.yml`, `public/ios/version.json`.
- **Status:** **PR #18 MERGED**; web live; native build 21 at `/ios/`.
- **Coordination / still gating real workout data for Joe:** apply
  `2026-06-24-...` + `2026-07-05-health-workouts.sql` in Supabase, and confirm the
  HealthKit plugin is **detected** (Settings → Apple Health diagnostics; else
  reinstall build 21 from `/ios/`). The native Connect diagnosis (PR #12) is still
  the gate for ALL real HealthKit data.

### 2026-07-08 21:15 EDT — Claude Dispatch — Workout duplicate detection + manual override (extends #18)
- **What:** Cross-source duplicate handling on the Activity section. Detection:
  compatible activity (alias map: "Running" ≈ "Outdoor Run" …) + ≥50% time-IoU +
  DIFFERENT source → one cluster. Auto-primary by source priority (Apple Watch >
  fitness apps [Strava/Garmin/Whoop/Peloton/…] > generic > manual); non-primary
  members auto-ignored (`reason='duplicate'`) and subtracted from Out. UI: cluster
  renders as ONE row with a "N sources" badge + "Counted: X · Also seen: Y";
  tap → expand to **Count this** (switch primary) or **Treat as separate**
  (un-merge). Swipe-ignore still works per cluster.
- **Key modeling note:** HealthKit's raw ActiveEnergyBurned SUM double-counts a
  run recorded by two apps, so `Out = total − ignored(dupes+user)` is correct
  (removes the double-count). Demo models this: raw total 755, deduped 505.
- **Files/area:** `src/lib/health/workouts.ts` (clustering + `buildWorkoutModel`
  + override state), `useWorkouts.ts`, `ActivitySection.tsx`, `useEnergyData.ts`
  (Out via `buildWorkoutModel().contributing`), migration `+cluster_id`,
  `+ignored_reason`.
- **Status:** branch `feat/diary-workout-itemization` → **DRAFT PR #18** (still
  not merged — real data needs native build + sync). All paths verified via
  `?workoutDemo=1` (planted AW+Strava run dup): dedup 505, Count-this→510,
  un-merge→755, ignore→260, card Out in lockstep. tsc/lint clean, **347 tests**
  (+10), prod build clean.
- **Coordination:** override state is localStorage
  (`health.workoutPrimary.v1` / `health.workoutUnmerged.v1`) alongside the
  existing ignore set → all move to `HealthWorkouts` cols when the migration +
  sync land. Profile Male/Female fix (PR #17) **confirmed on main** — safe to
  close that PR.

### 2026-07-05 18:56 EDT — Claude Dispatch — Diary Activity section: workout itemization + swipe-to-ignore
- **What:** New Diary DAY section (below the Energy Balance card, above meals)
  listing the discrete workouts contributing to Active energy + an "Ambient
  activity" row. Swipe-left → Ignore (red); ignored rows collapse into
  "Ignored (N)" with per-row Restore; Undo snackbar (5s). **Ignoring subtracts
  that workout's kcal from the card's Out in real time** (shared ignore state +
  `WORKOUTS_CHANGED` event; `useEnergyData` sets today's active = total − ignored).
  Section self-hides when the day has no workouts/ambient. **DAY only** — not
  added to WEEK/MONTH (per Joe; confirm before treating those).
- **Files/area:** NEW `src/lib/health/workouts.ts` (+test), `useWorkouts.ts`,
  `src/components/ActivitySection.tsx`; edits to `useEnergyData.ts` (Out recalc),
  `EnergyBalanceCard` unaffected, `index.ts` + `HealthPlugin.swift` (`readWorkouts`),
  `SwipeableRow.tsx` (additive `hideLeftAction` prop), `Diary.tsx` (inject).
- **Migration:** `scripts/migrations/2026-07-05-health-workouts.sql`
  `[draft — NOT applied]` — `HealthWorkouts` table (per-workout ignore, RLS).
- **Status:** branch `feat/diary-workout-itemization` → **DRAFT PR** (not merged):
  UI + interaction fully verified via `?workoutDemo=1` (list, swipe-ignore, Out
  505→260, restore, snackbar), but real workout data needs the native build +
  sync, so it can't function with Joe's real data yet. tsc/lint clean, 321 tests,
  prod build clean.
- **Coordination / caveats:**
  - Ignore state is **localStorage** (`health.ignoredWorkouts.v1`) for now →
    moves to `HealthWorkouts.ignored` when the migration + sync land.
  - `HealthPlugin.readWorkouts` is **native — unverified without an iOS build.**
  - The Out recalc adjusts *today's* active in the shared 30-day series, so it
    also very slightly lowers the 7d/30d average Out (today is one of those days).
    Arguably correct; flagged for Joe.
  - `SwipeableRow` gained an optional `hideLeftAction` (defaults false — meal rows
    unaffected).
### 2026-07-06 18:43 EDT — Claude Code — Token fixes SHIPPED: summarizer revived (PR #19), attribution telemetry (PR #20), incremental conversation caching (PR #21)
- **What:** All three audited fixes merged to main:
  - **PR #19 (`18e9c7e`)** — compaction summarizer revived (`TIER_MODELS.tier1_chat`)
    AND input-bounded: new exported `boundOlderForSummary()` caps the summarized
    slice to the most recent 40 dropped messages on a `findSafeSplit` boundary.
    Standalone api tsc error count dropped 39→38 (the dead reference was one of
    the latent set).
  - **PR #20 (`ab097f8`)** — ChatHistory gains `ModelUsed`/`ModelTier`/
    `CacheCreationTokens` (nullable; code degrades gracefully pre-migration via
    `attributionColumnsAvailable`, and the #190 retry now drops BOTH optional
    column sets so a partial schema can't lose rows). `roundUsage` captures
    `cache_creation_input_tokens`. `estimateTurnCostUsd` now prices cache reads
    0.1x / writes 2x (backward-compatible signature).
    **⚠ MIGRATION NOT APPLIED:** `scripts/migrations/2026-07-06-add-model-attribution-columns.sql`
    needs a paste-run in the Supabase SQL editor (remote apply failed — pooler
    region unknown). Until then attribution silently degrades.
  - **PR #21 (`198e3dd`)** — new `withTailCacheMarker()`: per-request copy of the
    conversation with a third cache breakpoint (5m TTL) on the tail message's
    last text part, so rounds 2+ read the growing conversation at 0.1x instead
    of full rate (~$2.8–3.6/mo, ~30% of the bill). COPY-ON-WRITE: the shared
    `conversation` objects are never mutated — markers exist only on per-request
    copies. 8-angle adversarial review: one finding (tool-role parts-array wire
    shape) — settled by LIVE OpenRouter probes: 200 OK, 4,489 tokens written to
    cache through a marked tool tail and read back on the follow-up call.
- **Why:** Joe approved the audit's implementation order (accuracy bug first,
  then observability, then the big billing win).
- **Files/area:** `api/chat.ts`, `api/_lib/model-router.ts(+test)`,
  `api/chat.test.ts`, new migration SQL.
- **Status:** all merged to main; **329 tests green**; builds clean; standalone
  api tsc zero new errors across all three PRs.
- **Coordination — for Dispatch:**
  1. **Run the 07-06 migration** (see ⚠ above) — and note the 06-24 health
     migration is STILL unapplied too.
  2. Requests to the model now flow through `withTailCacheMarker(conversation)`
     — if you touch the round loop, keep the copy-on-write rule (never mutate
     `conversation` messages, never mark assistant tails).
  3. **Post-deploy gate:** round-2+ `CachedTokens` should jump ~14K → ~25-30K.
     If OpenRouter 400s appear on tool rounds, revert PR #21 only.
  4. `estimateTurnCostUsd` gained optional cached/cacheCreation params — pass
     them if you add call sites, or costs get overstated.

### 2026-07-06 09:31 EDT — Claude Code — Token-usage audit v2 (analysis only, no code changed) — found a DEAD compaction summarizer
- **What:** Multi-agent audit of real token spend using the live
  InputTokens/OutputTokens/CachedTokens columns (2026-06-25→07-05: 130 calls,
  3.86M input, 0.79% output, **34.8% cache-hit**, ~$9–12/mo). Full ranked +
  adversarially-verified optimization list is in the chat session; headline
  findings for both agents:
  - **BUG — compaction summarizer is DEAD since bbe914d (06-26):** `api/chat.ts`
    (~line 816) calls `MODEL_TIERS.haiku.model` but `MODEL_TIERS` doesn't exist
    anywhere (router exports `TIER_MODELS`); every compaction call throws
    ReferenceError, swallowed → `summary:null`. History has been hard-truncated
    with NO summary for 10 days. The #204 api/-not-typechecked class again.
    **Fix must ALSO bound the summarizer input** — the older-slice is ~200K tok
    (whole-table fetch), at/over Haiku's context; a naive one-line fix would 400
    or cost $25–40/mo. Cap to ~30–50 recent dropped messages.
  - **Cache truth:** cached prefix = exactly tools+BASE_SYSTEM (14,159 tok, 1h
    TTL). Dynamic block + history are NEVER cached → rounds 2+ (64.6% of calls)
    re-bill ~18K tok/round full-rate. 60.9% of round-1 calls have cached=0
    (TTL misses between sporadic turns).
  - Top verified fixes: (1) moving cache breakpoint on the conversation tail
    (5m TTL, copy-on-write, never mark assistant msgs) ≈ $2.8–3.6/mo, billing-
    only, zero prompt-byte change; (2) fix+bound the summarizer; (3) A/B Haiku
    vision for photo turns behind an offline replay eval; (4) persist
    ModelUsed/Tier + CacheCreationTokens columns (attribution is currently
    impossible) + fix `estimateTurnCostUsd` cache pricing; (5) max_tokens=4096 +
    MAX_TOOL_ROUNDS 25→12 **only with finish_reason='length' handling** (a naive
    cap can CREATE a retry-burn via truncated tool JSON).
  - Rejected after adversarial verify (don't resurrect without re-reading the
    verdicts): moving dynamic context out of the system msg (the sliding
    compaction window busts cross-turn cache anyway), client watchdog abort
    (server dies at 60s before the 120s watchdog), BASE_SYSTEM/tools dedupe
    (it's inside the cached prefix, and the runtime guard at chat.ts:~2044
    greps the prompt for those exact strings).
- **Why:** Joe asked for a comprehensive token-usage review ("reduce as much as
  possible without compromising accuracy").
- **Files/area:** none changed — read-only audit. Stale comments noted:
  Chat.tsx:387 says MAX_TOOL_ROUNDS=8 (actual 25); model-router.ts:17-19 header
  still says tier1=Gemini Flash (actual Haiku since #206 revert).
- **Status:** analysis delivered; implementation pending Joe's pick.
- **Coordination:** if either agent touches `api/chat.ts` compaction or caching
  before the fixes ship, read this entry first. The summarizer fix is the
  urgent one — it's an ACCURACY bug (no continuity summary at all), not a cost
  tweak.

### 2026-07-03 10:44 EDT — Claude Dispatch — UI polish: Profile layout + Energy Balance card tighten
- **What:** (1) **Settings > Profile:** Birth Date + Sex now full-width-stacked on
  phones (`grid-cols-1 sm:grid-cols-2`) + `appearance-none` on the date input;
  Height/Weight kept as their own 2-col row. (2) **EnergyBalanceCard:** dropped the
  per-box captions ("under burn"/"over burn"/"even" and "Basal only") so In/Out/
  Deficit are equal height, and added one muted line under the row —
  `Out: {basal} basal [+ {active} active]` (active only when >0). Added
  `avgBasal`/`avgActive` to `AverageBalance`/`averageBalance` for the breakdown.
- **Why:** Joe: iOS date control overran the Sex column; and the Deficit box's
  "under burn" caption made the 3 boxes uneven. Wanted basal/active itemized
  without extra real estate.
- **Files/area:** `src/pages/Settings.tsx`, `src/components/EnergyBalanceCard.tsx`,
  `src/lib/health/energy-balance.ts`. Two commits (one per fix).
- **Status:** branch `polish/profile-layout-and-energy-card-cleanup` → merge.
  tsc/lint clean, **313 tests**, prod build clean. Verified at 320/375px in the
  (Chromium) preview via bounding-box inspection.
- **Coordination:** The Profile overrun was **not reproducible in the Chromium
  preview at any width** — it's an iOS-WebKit `input[type=date]` quirk; the fix is
  geometric (full-width on phone) so it can't recur. `averageBalance` gained
  `avgBasal`/`avgActive` (additive; existing logic untouched — safe for the
  auto-BMR path). Applies to day/week/month (same card).

### 2026-07-02 12:10 EDT — Claude Code — Chat day-separation: day-rule dividers + day markers in the model's history
- **What:** (1) **Visual:** day boundaries in the Chat stream now render as a
  full-width horizontal rule with a date label ("Today" / "Yesterday" / weekday
  / absolute) — new `dividerKind()` + `formatDayDivider()` in `chat-helpers.ts`;
  same-day >1h gaps keep the old subtle centered time label (`shouldShowDivider`
  is now a thin wrapper over `dividerKind`, existing tests untouched).
  (2) **Model:** new exported `annotateNewDayMarkers()` in `api/chat.ts` prefixes
  `[New day: Wednesday 2026-07-01]` to the FIRST user message of each local day
  when mapping ChatHistory rows → model messages (markers are prefixed into
  existing messages, never inserted as new ones — compaction turn-counting,
  trailing-user stripping, and tool pairing untouched; deterministic from
  CreatedAt+offset so the prompt-cache prefix stays stable). BASE_SYSTEM gained a
  "DAY MARKERS" section explaining them (and: never echo them). (3)
  `buildStaleSinceText` → `buildTemporalContext`: always emits "Today is
  <weekday>, YYYY-MM-DD (user local)"; when the previous user message was on an
  earlier LOCAL day it emits a strong "DAY BOUNDARY" notice (fires even on a
  short 11:58 PM → 12:05 AM gap); else the old #76 stale-gap hint. (4) The
  compaction summarizer is told to attribute foods to explicit calendar dates
  using the markers.
- **Why:** Joe never says "good morning" — he wakes up and keeps messaging the
  same thread. ROOT CAUSE: `rowToMessage` drops `CreatedAt`, so the model saw one
  flat undated stream and mentioned yesterday's food as if it were today's. The
  UI's old day divider was also just a faint text label, easy to miss.
- **Files/area:** `src/lib/chat-helpers.ts`, `src/pages/Chat.tsx` (items memo +
  render), `api/chat.ts` (annotateNewDayMarkers, weekdayName, buildTemporalContext,
  BASE_SYSTEM, summarizer), tests in `src/lib/chat-helpers.test.ts` +
  `api/chat.test.ts`.
- **Status:** **MERGED to main via PR #16** (merge `1aa4fe0`, 2026-07-02).
  `tsc -b` + build clean,
  **313 tests green** (296 + 17 new). **api/ standalone tsc: zero NEW errors** —
  note there are **39 pre-existing latent type errors** in api/ (tools.ts
  ToolContext.auth, chat.ts toolResult unknowns, etc.) visible under
  `npx tsc --noEmit --ignoreConfig --skipLibCheck --strict --module nodenext
  --moduleResolution nodenext api/chat.ts` — identical count on main; future
  cleanup candidate.
- **Coordination — for Dispatch:** BASE_SYSTEM changed (day-markers section) →
  one-time prompt-cache invalidation; the marker text must stay deterministic
  (fixed English weekday table, no toLocaleDateString) — don't localize it.
  History mapping now goes through `annotateNewDayMarkers` (which wraps
  `rowToMessage(row, false)`); if you touch history assembly, keep markers
  user-row-only and prefix-style (no synthetic messages).

### 2026-07-02 11:44 EDT — Claude Code — Settings overhaul: birth date replaces stored age; weight locks to Apple Health; page decluttered
- **What:** (1) The BMR profile now stores a **birth date** (`birthDate`
  "YYYY-MM-DD") instead of a static age — age is derived at read time via a new
  pure `ageFromBirthDate()` in `bmr-calculator.ts`, so it never goes stale.
  `loadSettings()` soft-migrates a legacy stored `ageYears` to an approximate
  Jan-1 birth date (age stays correct at migration time) so Out doesn't blank.
  (2) The Profile **weight field locks** (read-only + "Synced from Apple
  Health") when the app runs native AND Health is connected AND a synced value
  exists — AH is the weight source of truth; the empty-value case stays
  editable so BMR can't get bricked. (3) **Settings page decluttered**: new
  order Profile → Goals → Apple Health → Reminders → AI → App → Account;
  "Daily Targets" + "Energy Goal" merged into one **Goals** card; Camera toggle,
  What's new, Dev Notes, and the iOS-updates link merged into one **App** card
  (divided rows); footer iOS link removed (now an App row).
- **Why:** Joe: settings getting cluttered; wanted age locked to a birth date
  and weight locked to AH when connected.
- **Files/area:** `src/lib/settings.ts` (field swap + migration),
  `src/lib/health/bmr-calculator.ts` (+`ageFromBirthDate`),
  `src/lib/health/useEnergyData.ts` (derive age, 1 line), `src/pages/Settings.tsx`
  (layout overhaul), `EnergyBalanceCard.tsx` (hint copy "age" → "birth date").
  Tests: +`src/lib/settings.test.ts` (migration) and ageFromBirthDate cases in
  `bmr-calculator.test.ts`.
- **Status:** **MERGED to main via PR #15** (merge `f2885ab`, 2026-07-02).
  `tsc -b` + `vite build` clean, **296 tests green** (288 + 8 new); my files
  lint-clean.
- **Coordination — for Dispatch:** `HealthPanel.tsx` untouched (component only
  repositioned in the Settings page — it now sits right after Goals). I read
  `isHealthConnected`/`isHealthNativePlatform` from `connection.ts` (read-only)
  for the weight lock. **`UserSettings.ageYears` no longer exists** — anything
  you build against the profile should use `birthDate` + `ageFromBirthDate()`.
  The weight-lock check is render-time; if you ever add an in-page
  connect-state event, the Profile card could subscribe to unlock live.

### 2026-07-02 10:35 EDT — Claude Code — Clean Diary (In/Out/Deficit) + auto-BMR basal; killed the perpetual dead "Connect" CTA
- **What:** Reworked the Diary energy view. **Calories Out is now basal (BMR,
  Mifflin-St Jeor from a new Settings profile) + active (Apple Health, 0 when
  off/disconnected)** instead of reading basal from HealthKit. The card is now a
  clean **In / Out / Deficit + macros + weight** (removed the big Net hero, the
  dead `compact`/`CompactBody`/`BigStat` path, and the blocking "Connect Apple
  Health" CTA). When the profile is incomplete the card shows a "complete your
  profile" link to Settings; when there's no active source it says Out is
  basal-only and AH is optional.
- **Why / ROOT CAUSE:** the real bug behind Joe's "Connect does nothing / Out is
  always blank" wasn't just the stale native install — it was the **false premise**
  in `energy-balance.ts` that "HealthKit emits basalEnergyBurned automatically from
  the Health profile." It does **not** without an Apple Watch. Joe uses a Whoop,
  so AH has no basal → `useEnergyData` gated every day on `basal>0` → every day was
  null → `avgBurned` always null → the Connect CTA showed forever and Out never
  populated. Reinstalling would NOT have fixed it. Computing basal locally makes Out
  work regardless of AH.
- **Files/area:** `src/lib/settings.ts` (+`Sex` type, `heightCm`/`ageYears`/`sex`/
  `weightLb` — null-defaulted, backward-compatible), NEW `src/lib/health/bmr-calculator.ts`
  (`computeBmr`+`lbToKg`, pure), `src/lib/health/useEnergyData.ts` (BMR injection +
  new exported pure `buildDailyEnergy` helper + best-effort AH-weight → profile seed),
  `src/lib/health/energy-balance.ts` (comment/JSDoc only — **no logic/type change**),
  `src/components/EnergyBalanceCard.tsx` (rewrite), `src/pages/Settings.tsx` (Profile
  section + `NullableNumberField`). Tests: NEW `bmr-calculator.test.ts` +
  `useEnergyData.test.ts` (day-build). Plan file: `quirky-snacking-tome`.
- **Status:** **MERGED to main via PR #14** (merge `c68d172`, 2026-07-02). `tsc -b`
  clean, `vite build` clean, **288 tests green** (277 + 11 new). Lint: my files clean
  (pre-existing set-state-in-effect errors remain in `EntryDetailModal.tsx`/`Chat.tsx`,
  untouched). Deploying to prod for Joe to test on device. **Action for Joe:** enter
  Settings → Profile (height/age/sex/weight) so Out computes.
- **Coordination — for Dispatch:** I deliberately kept this to the **Diary consumer
  of the health lib** and read AH + compute BMR **LIVE per session** — I did **NOT**
  touch `HealthPanel.tsx`, the native connect flow, or the unapplied
  EnergyDaily/WeightSamples tables you're redesigning for Whoop, so no collision with
  the multi-source persistence work. `energy-balance.ts` is comment-only. When Whoop
  active energy lands, it flows into Out via the existing `active` slot with no card
  change. Weight display is intentionally **AH-only** (Joe's choice); `weightLb` in
  Settings is just the BMR input (AH best-effort seeds it).

### 2026-06-29 21:36 EDT — Claude Dispatch — Removed Energy Balance card from Chat (Diary-only now)
- **What:** Removed `<EnergyBalanceCard>` (+ its import) from `src/pages/Chat.tsx`.
  The card is **Diary-only** now. Component is unchanged and still reused by Diary
  (day/week/month); only the Chat consumer is gone. Chat is back to header →
  message stream → composer.
- **Why:** Joe: "Why do we have this card in front of the chat?" It pushed his
  meals down and showed a half-empty card (no AH connection). My scope-creep —
  the original direction was AH data on **Diary only**.
- **Files/area:** `src/pages/Chat.tsx` (removal only).
- **Status:** branch `fix/remove-energy-balance-from-chat` → merge. tsc clean,
  277 tests; verified in dev (Chat has no card, Diary still does, no console errors).
- **Coordination — DO NOT re-add the card to Chat.** It lives only on Diary by
  design. (The `compact` mode on EnergyBalanceCard is now unused but kept for
  potential reuse.)

### 2026-06-29 19:08 EDT — Claude Dispatch — Health Connect dead in NATIVE app → diagnostics + root cause
- **What:** Joe corrected me — he's **in the native app**, and Connect still does
  nothing. Added a non-swallowing `health.diagnose()` and a **Diagnostics block**
  in Settings → Apple Health (always visible on native): app build number
  (`App.getInfo()`), "HealthKit plugin detected ✓/✗", "HealthKit on device ✓/✗",
  and the raw bridge error. Fixed HealthPanel to branch on the **synchronous**
  native check (not `isAvailable()===false`, which a missing-plugin native shell
  also returns — it was wrongly showing the "Safari" message to native users).
  When the plugin isn't detected, the panel now says "this build predates the
  feature — reinstall" + link. Connect failures now also `reportError()` to the
  bug system.
- **Why / ROOT CAUSE (high confidence):** the shipped build is correct — OTA
  `1.0.20` (commit `be4b0c4`, build run 2026-06-25) has HealthPlugin registered
  (4 pbxproj refs), the `com.apple.developer.healthkit` entitlement, and both
  Info.plist usage strings, and it signed successfully. **But the prior native
  build was 2026-06-14 (widgets), before the plugin (06-24).** If Joe installed
  before 06-25, his native shell has no HealthPlugin → `isAvailable()` throws
  "not implemented" → swallowed to false → Connect can't work. The web JS is
  always current (remote-URL); the Swift layer is frozen at install time.
- **Files/area:** `src/lib/health/index.ts` (`diagnose()` + `HealthDiagnostics`),
  `src/components/HealthPanel.tsx`.
- **Status:** branch `fix/health-connect-diagnostics` → PR/merge. tsc/lint clean,
  277 tests; web path verified (install link, diagnostics native-only, no crash).
- **Coordination / for Joe:** Open Settings → Apple Health on the phone and read
  the Diagnostics block. If **App build < 20** or **plugin not detected** →
  reinstall from `/ios/` (build 20 has it). If build = 20 and plugin still not
  detected → real plugin-registration bug, investigate next. Native build number
  was previously invisible — that gap is what hid this.

### 2026-06-29 18:59 EDT — Claude Dispatch — Hotfix: Health "Connect" never a dead end on web
- **What:** In web/PWA (Safari, `Capacitor.isNativePlatform()===false`) the Energy
  Balance card's HealthKit "Out" now shows an explanatory note + an **"Install the
  iOS app"** link (→ `/ios/`) instead of a Connect button that can't work. Same
  link added to the Settings → Apple Health panel. Drove it off a new synchronous
  `isHealthNativePlatform()` so there's no null/loading window where a disabled
  button flashes.
- **Why:** Joe tapped a dead "Connect Apple Health" button. Root cause: HealthKit
  only exists in the native Capacitor shell; Safari/PWA can't reach it. His client
  was also serving a **stale service-worker bundle** (current code already showed
  text, not a button) — a reload picks up the fix.
- **Files/area:** `src/components/EnergyBalanceCard.tsx`, `src/components/HealthPanel.tsx`,
  `src/lib/health/connection.ts`.
- **Status:** on branch `fix/health-connect-button-web-context` → merging to main.
  tsc clean, lint clean, 277 tests green; verified in dev (web shows install link,
  no dead button).
- **Coordination / shared state the other agent + Joe need:**
  - **The native iOS app already exists & is installable:** OTA build `1.0.20`
    (built 2026-06-25, *after* HealthKit plugin landed 06-24) is live at `/ios/`.
    Joe likely just hasn't installed it — that's the real unblock, not new TestFlight
    work. Phase 5 = "install + confirm Apple-portal HealthKit capability + device
    UDID," not "build from scratch."
  - **Migrations — STILL NOT APPLIED:** `2026-06-24-health-integration.sql`
    `[committed, NOT applied to Supabase]` (creates EnergyDaily/WeightSamples/etc).
    Whoop token-storage migration `[not written yet]`. No EnergyDaily persistence
    until Joe runs these.
  - **EnergyDaily is being redesigned** for multi-source (`(user_id, Day, Source)`)
    by the Whoop work — don't build on the old active/basal-column shape.

### 2026-06-29 09:53 EDT — Claude Code — Added the Design Journal + CLAUDE.md pointer
- **What:** Created this `DESIGN_JOURNAL.md` and a minimal root `CLAUDE.md` that
  instructs every Claude agent to read this file before substantial work and append
  a timestamped entry after meaningful edits.
- **Why:** Joe has two agents (Claude Code + Claude Dispatch) working the repo
  concurrently; they need a shared, human-readable coordination trail to avoid
  collisions and hand off context.
- **Files/area:** `DESIGN_JOURNAL.md`, `CLAUDE.md`.
- **Status:** shipping to main.
- **Coordination:** Both agents — please adopt the entry format above. Source of
  truth for *what changed* is still git; this is the *why / who / in-flight* layer.

---

> Everything below this line is a **one-time reconstruction from `git log`** to give
> the other agent the current lay of the land. It is not first-hand authored history
> — see the referenced commits/PRs for detail. New entries go **above** this line.

### ~2026-06-29 — (from git) — Whoop OAuth integration — IN PROGRESS
- **What:** Branch `feat/whoop-oauth-integration`; `docs/WHOOP_SETUP.md` added for
  Joe's Whoop developer-app registration (commit `4a17cb6`). Pulls calories-burned
  from Whoop as an alternative to Apple Health.
- **Status:** active branch, not yet merged to main at the time of this snapshot.
- **Coordination:** whoever owns this — claim it in **In flight** so the other agent
  doesn't also touch the energy-balance / health-sync surfaces.

### ~2026-06-28 — (from git) — Health: Energy Balance dashboard (In/Out/Net)
- **What:** Energy Balance card (consumed vs burned vs net), Today/7d/30d averages,
  tab-driven card shared by Chat & Diary, plus an energy-goal setting in Settings
  (`energyGoalType`/`energyGoalKcal` in `src/lib/settings.ts`). Commits `0e8eba2`,
  `0032b4e`, `4b5367b`, `4364d34`; PRs #5/#7.
- **Coordination:** This is the surface the historical weight/deficit timeline
  (DevNote #202) builds on. Touches `src/lib/health/*`, Diary, Settings.

### ~2026-06-27..28 — (from git) — Autonomous model routing (supersedes my casual→Haiku idea)
- **What:** Server now autonomously routes each turn across a provider mix —
  Gemini Flash / Sonnet / Opus by function (chat / photo_analysis / agentic).
  Commits `a27d77c`, `bbe914d`; PRs #4/#7. `ChatResponse` now returns
  `modelUsed`/`modelTier`/`chatFunction` (see `src/lib/api.ts`).
- **Coordination:** This **replaces** the "route casual turns to Haiku" idea from my
  token-cost work — model selection is no longer a single default. Anyone touching
  model choice should work within this router, not the old `const model = …` path.

### ~2026-06-26..27 — (from git) — Chat turn resilience + bug fixes #203–#206
- **What:** #203 surface real error + hint on failed multimodal turns; **#204 remove
  a dangling `hasMostImportantRule` reference that ReferenceError-crashed EVERY
  turn**; #205 activity-aware idle stream timeout; #206 stop a turn-recovery infinite
  loop (+ reverted chat Tier 1 to Haiku); server-side turn-resilience centralizing
  turn limits / raising round caps. Commits `92c9326`, `c83b566`, `f6df530`,
  `99df068`, `9834a77`, `078646f`.
- **Coordination — IMPORTANT LESSON:** #204 was caused by **my** token-trim self-check
  edit leaving a `hasMostImportantRule` reference behind. `api/` is **not** covered by
  `tsc -b`, so the undefined-var reached prod and crashed every chat turn. **Before
  shipping anything under `api/`, run a standalone `tsc --noEmit` over the api files.**
  (Also recorded in `memory/api_not_typechecked.md`.)

### ~2026-06-25..26 — (from git) — Token-cost optimization (Claude Code)
- **What:** 1h prompt-cache TTL (the dominant lever for sporadic usage), image
  downscale 1280→1024, Haiku for the compaction-summary call, auto-continue cap
  5→2, safe system-prompt trim (−805 tok/cold message with a tightened self-check),
  and slimmed `list_entries` context fed to the model. Token-usage columns migration
  (`2026-06-15-add-token-usage-columns.sql`) finally applied — per-turn
  Input/Output/Cached now persist on `ChatHistory`. See `docs/token-audit.md`.
- **Coordination:** Validate real savings from the now-live `ChatHistory` token
  columns before further prompt surgery. NB the model-routing work above changed the
  model-selection path my plan assumed.
