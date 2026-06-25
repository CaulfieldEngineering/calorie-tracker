# Apple Health integration — design

Status: **in progress** (branch `feat/apple-health-integration`). Supersedes the
HealthKit section of `docs/roadmap-ios-native.md`, which planned a community
plugin; this doc reflects the decisions actually taken.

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
| `writeNutrition(samples[])` | Save `HKQuantitySample`s for dietaryEnergyConsumed / dietaryProtein / dietaryCarbohydrates / dietaryFatTotal, grouped via `HKCorrelation` (food), tagged with the CT entry id in metadata for idempotency |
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

- **`FoodEntries."SyncedToHealthAt"`** (new column, `timestamptz`, nullable).
  Null = not yet written to HealthKit. The foreground sync writes unsynced rows
  and stamps this. Single-user / single-phone, so a global marker is correct;
  revisit if multi-device.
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

- **Trigger:** (a) immediately after a food entry is saved on iOS
  (hook the existing tool-result path in `src/pages/Chat.tsx`), and (b) on a
  foreground sweep that writes any `FoodEntries` with `SyncedToHealthAt IS NULL`
  since the last sync (covers entries logged on the web).
- **Idempotency:** each HealthKit sample carries the CT entry id in metadata; a
  re-run skips entries already stamped `SyncedToHealthAt`, and HealthKit's own
  dedupe on (source, type, time, value) is a second line of defense.
- **Conflict resolution:** one-way. We never read nutrition back, so edits made
  inside Apple Health are ignored. If a CT entry is edited, the v1 behavior is
  to leave the original HealthKit sample (acceptable for v1; a later version can
  delete-and-rewrite by stored sample id).

### Pull (weight + energy → app), one-way

- **Trigger:** foreground on app open (debounced — skip if pulled in the last
  5 min) and on the manual "Sync now" button; later, the background task.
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
- Re-writing/deleting HealthKit samples when a CT entry is edited or deleted.
- Steps, heart rate, workouts, body-fat, exercise minutes (readable later if
  wanted; not in this sprint).
