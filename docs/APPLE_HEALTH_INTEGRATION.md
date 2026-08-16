# Apple Health integration — design

Status: **shipped**; nutrition push overhauled 2026-08-16 (see "Push" below).
Supersedes the HealthKit section of `docs/roadmap-ios-native.md`, which planned
a community plugin; this doc reflects the decisions actually taken.

Scope confirmed with Joe (2026-06-24):

- **Write** logged nutrition into Apple Health: dietary energy (calories),
  protein, carbohydrates, fat (total). Basic macros only for v1 — no
  fiber/sugar/sodium/water yet.
- **Read** from Apple Health into the app: body mass (weight), active energy
  burned, basal energy burned.
- Weight and energy are **persisted** (new Supabase tables) and surfaced in the
  app — weight as a trend, energy for a net-calorie / deficit figure. Not
  AI-context-only.
- Sync runs in the **foreground** (app open + manual button) first; **background**
  (BGAppRefreshTask) lands as a fast follow.

## How this fits the existing app — no second project, no web downtime

The app is already a Capacitor iOS shell wrapping the React PWA. The shell runs
in **remote-URL mode**: `capacitor.config.ts` sets `server.url` to the
production Vercel deployment, so the WebView loads the live site and every web
deploy reaches iOS users on next launch with no native rebuild. The native
shell is rebuilt (in GitHub Actions, OTA-installed) only when `ios/**` or
`capacitor.config.ts` changes.

HealthKit is **purely additive native code** in that shell:

- The Swift plugin compiles into the iOS app target. It is invisible to the web
  build and the Vercel deployment is never touched.
- The JS wrapper (`src/lib/health/`) ships in the normal web bundle but
  **no-ops on web** — `isAvailable()` returns false off-device and every call
  short-circuits. Browser users are unaffected.

There is no fork, no parallel codebase, and the web app stays up throughout.
One codebase, two runtimes (browser and WKWebView), exactly as today.

## Plugin choice — custom Capacitor Swift plugin (`HealthPlugin.swift`)

The repo currently has `capacitor-health` (mley / Cap-go) installed and wired
into the native project, but **it cannot do the job**:

- No write capability at all — it cannot push nutrition.
- No body-mass (weight) read.
- No basal-energy read (its aggregate query supports only
  `steps | active-calories | mindfulness`).
- Of the seven requested metrics it covers exactly one (active energy).

The write-capable community plugins (`@perfood/capacitor-healthkit`,
`@felipeclopes/capacitor-healthkit`) are read-focused and have weak/unproven
nutrition-write APIs. Rather than depend on one, we write a small purpose-built
plugin, because:

- It targets exactly the seven metrics — no unused surface, no over-engineering.
- It is the only reliable way to **write** nutrition samples and **read**
  bodyMass + basal energy.
- It can host the **native background-sync** task (BGAppRefreshTask), which a
  JS-only plugin cannot — in remote-URL mode the WebView is not running while
  suspended, so background work must be native Swift.
- It matches the repo's existing pattern: two custom Swift plugins already live
  in `ios/App/App/` (`PhotoLibraryPlugin.swift`, `WidgetBridgePlugin.swift`),
  compiled into the App target and built automatically by the CI workflow. Joe
  never opens Xcode.

`capacitor-health` will be removed (`npm uninstall capacitor-health` +
`npx cap sync ios`) since it is unused and redundant.

### Native surface (`HealthPlugin`, jsName `Health`)

| JS method | HealthKit operation |
|---|---|
| `isAvailable()` | `HKHealthStore.isHealthDataAvailable()` |
| `requestAuthorization(read[], write[])` | `requestAuthorization(toShare:read:)` for the mapped types |
| `writeNutrition(samples[])` | Blind append: save `HKQuantitySample`s for dietaryEnergyConsumed / dietaryProtein / dietaryCarbohydrates / dietaryFatTotal, grouped via `HKCorrelation` (food). Not used by the sync engine — it cannot express an edit or a delete |
| `reconcileNutrition(start, end, samples[])` | **The sync primitive.** Makes a date range match `samples` exactly: keeps samples whose `ct_entry_id` + `ct_hash` still match, deletes the rest (edited, deleted, duplicated, legacy), writes what's new. Scoped to `HKSource.default()` so it can only ever touch data this app authored |
| `readWeight(startISO, endISO)` | Query `bodyMass` samples |
| `readEnergy(startISO, endISO)` | Query `activeEnergyBurned` + `basalEnergyBurned`, day-bucketed via `HKStatisticsCollectionQuery` |
| `getAuthStatus()` | Per-type `authorizationStatus(for:)` so the UI can show granted/denied/not-asked for write types (iOS only reliably reports write status) |

HealthKit type mapping:

| App concept | HealthKit identifier |
|---|---|
| Dietary calories | `HKQuantityTypeIdentifierDietaryEnergyConsumed` (kcal) |
| Protein | `HKQuantityTypeIdentifierDietaryProtein` (g) |
| Carbohydrates | `HKQuantityTypeIdentifierDietaryCarbohydrates` (g) |
| Fat (total) | `HKQuantityTypeIdentifierDietaryFatTotal` (g) |
| Weight | `HKQuantityTypeIdentifierBodyMass` (kg canonical; displayed in lb) |
| Active energy | `HKQuantityTypeIdentifierActiveEnergyBurned` (kcal) |
| Basal energy | `HKQuantityTypeIdentifierBasalEnergyBurned` (kcal) |

## Entitlements & Info.plist

Already present:

- `ios/App/App/App.entitlements` → `com.apple.developer.healthkit` = true.
- `Info.plist` → `NSHealthShareUsageDescription` (read) is set.

Changes needed:

- `NSHealthUpdateUsageDescription` currently disclaims writing ("Calorie Tracker
  does not write data to Apple Health"). It must be rewritten to describe the
  write feature, e.g. *"Calorie Tracker writes your logged meals (calories and
  macros) to Apple Health so your nutrition shows up alongside your other health
  data."*
- For background sync (later phase): add the **Background Modes** capability
  (`processing` / `fetch`) and a `BGTaskSchedulerPermittedIdentifiers` array
  with `com.caulfieldengineering.calorietracker.refresh`. HealthKit
  **background delivery** does not require a separate entitlement beyond
  HealthKit itself.

No Apple-portal changes are required for HealthKit — `docs/ios-setup.md` already
enables it on the App ID and the ad-hoc profile authorizes it.

## Data model (Supabase)

New tables follow the existing convention: PascalCase names, `user_id uuid`
NOT NULL with a transitional DEFAULT of Joe's UUID, FK to `auth.users`, and an
`owner_only` RLS policy (service_role bypasses RLS; the API adapter keeps
working unchanged). See `scripts/migrations/2026-06-24-health-integration.sql`.

- **`FoodEntries."SyncedToHealthAt"`** — created by the migration but **not
  used**, and deliberately so. A server-side "already synced" flag is the wrong
  source of truth for what a *particular device's* HealthKit store contains: it
  desyncs the moment the user deletes data in the Health app, reinstalls, or
  switches phones, and it cannot represent "written, then edited". The sync
  engine instead asks HealthKit itself what it holds (`reconcileNutrition`),
  which is self-healing by construction. The column is left in place as a
  no-op rather than dropped, since nothing reads it.
- **`WeightSamples`** — `Id`, `user_id`, `Date` (sample time), `Weight_kg`,
  `Source`, `HKUUID` (HealthKit sample UUID, unique per user for idempotent
  upsert), `CreatedAt`. Drives the weight trend.
- **`EnergyDaily`** — `(user_id, Day)` unique, `ActiveKcal`, `BasalKcal`,
  `UpdatedAt`. One row per day, upserted each pull (totals climb through the
  day). Drives the net-calorie figure.
- **`HealthSyncLog`** — `Id`, `user_id`, `SyncedAt`, `Direction`
  (`push` | `pull`), `MetricType`, `Count`, `Error` (nullable). Audit trail for
  the Settings "last sync" display and debugging.

## Sync algorithm

### Push (nutrition → Apple Health), one-way

Implemented as **day-at-a-time reconciliation**, not an append. The app tells
HealthKit "here is everything I believe about this day — match it", which is
the only formulation that survives edits and deletions. See
`src/lib/health/nutrition-sync.ts` (pure core) and `sync-engine.ts` (the
engine).

- **Triggers**
  - *Entry changed* — `ct:entries-changed` (the diary cache's existing
    change signal) now carries `detail.days`, the local dates actually
    affected. Every mutation path funnels through that cache: AI chat tools,
    saved-meal logging, and Diary deletes. Debounced ~1.5s to coalesce the
    batch writes the AI often makes.
  - *App launch and resume* — sweeps the last 7 days, debounced to 5 minutes.
    This is what catches entries logged **on the web**, which never touch the
    phone's cache.
  - *Manual* — "Sync" in Settings covers 30 days; "Sync full history"
    re-checks every day from the earliest diary entry (minimum a year, hard
    cap 3 years against corrupt timestamps) against HealthKit, ignoring the
    local ledger. Long runs stream per-day progress events the panel renders
    as a counter.
- **Grain:** one local day, converted to a UTC instant range via
  `localDayToUtcRange` so late-evening meals land on the right day.
- **Idempotency:** every written sample carries `ct_entry_id` (which CT row)
  and `ct_hash` (a fingerprint of the macros + timestamp). A reconcile keeps
  anything whose id is still wanted *and* whose hash still matches, so
  re-running changes nothing and unchanged meals keep their HealthKit UUIDs.
  Because the keep-set admits each id only once, duplicates left behind by the
  old append-only sync are cleaned up on the first reconcile of that day.
- **Skip ledger:** `health.nutrition.dayLedger.v1` maps day → hash of the
  entry set last pushed, so an unchanged day costs one string comparison and no
  HealthKit traffic. It is a *cache of native state, never the source of
  truth* — it is dropped on disconnect and bypassed by the rebuild action.
- **Failure handling:** days that fail stay on a persisted dirty queue
  (`health.nutrition.dirtyDays.v1`) and are retried on the next change,
  resume, or manual sync. A failed *diary fetch* aborts without reconciling —
  reconciling a day against an empty set would delete that day's meals.
- **Conflict resolution:** one-way. Nutrition is never read back into the app,
  so meals added directly in Apple Health are left alone; anything the app
  itself wrote is owned by the app and will be brought back in line with the
  diary. Edits and deletions now propagate (v1 explicitly did not do this).

### Pull (weight + energy → app), one-way

- **Trigger:** foreground on app open (debounced — skip if pulled in the last
  5 min) and on the manual "Sync" button; later, the background task.
- **Weight:** read `bodyMass` since the last pull, upsert into `WeightSamples`
  by `HKUUID`.
- **Energy:** read active + basal day-buckets for the affected range, upsert
  into `EnergyDaily` by `(user_id, Day)`.
- **Conflict resolution:** read-only from the app's side. If Joe ever enters
  weight manually in CT, it is stored locally and **not** pushed to Apple Health
  in v1 (Apple Health stays the source of truth for weight).

### Debounce / dedupe

Foreground sync is debounced to 5 minutes; the manual button bypasses the
debounce. Each completed direction writes a `HealthSyncLog` row.

## Background sync — caveats (be honest)

Background sync is **best-effort, not realtime.** `BGAppRefreshTask` runs when
**iOS decides** — typically a handful of times per day, weighted by how often
Joe actually opens the app, battery state, and Low Power Mode. It can go a full
day without firing. The reliable path remains the foreground sweep on app open;
background is a bonus that keeps weight/energy fresher between opens.

Mechanics (Phase: background):

- Register `com.caulfieldengineering.calorietracker.refresh` in `AppDelegate`,
  schedule with `earliestBeginDate` ~15 min out, reschedule at the end of each
  run.
- The handler runs **native Swift** — it reads HealthKit and writes to Supabase
  **directly via PostgREST** using Joe's stored user JWT (the foreground app
  persists the current Supabase access/refresh token into the App Group
  container; the task refreshes it if expired). It does **not** call into the
  WebView's JS, which is not running while suspended.
- Nutrition is **not** pushed in the background (writes happen at log time in the
  foreground); the background task only pulls weight + energy.

## Distribution

Unchanged from `docs/ios-setup.md`. Native shell changes (this work touches
`ios/**`) trigger `.github/workflows/ios-build.yml` on push to `main`: a macOS
runner builds + ad-hoc-signs the IPA and commits it to `public/ios/`; Vercel
serves it; Joe installs OTA from
`https://calorie-tracker-beta-gold.vercel.app/ios/`. HealthKit needs no new
certificate, profile, or portal visit. TestFlight is not used for v1.

## What is explicitly out of scope for v1

- Fiber, sugar, sodium, water, and other nutrients.
- Reading nutrition back from Apple Health (push stays one-way).
- Pushing manually-entered CT weight into Apple Health.
- ~~Re-writing/deleting HealthKit samples when a CT entry is edited or
  deleted.~~ **Now in scope** — this is what `reconcileNutrition` does.
- Steps, heart rate, workouts, body-fat, exercise minutes (readable later if
  wanted; not in this sprint).
