# Roadmap — Native iOS App + Apple Health Integration (devnote #119)

Status: **planned, not started.** Roadmap doc only — no code yet.

Filed: 2026-05-28. Devnote: #119 (Type=feature, Severity=medium, Status=open). Supersedes legacy devnotes #1 (iOS wrapper) and #2 (Apple Health).

---

## Why now

Joe owns an Apple Developer account but the app has been PWA-only since day one (deliberate — see `memory/architecture.md`). With the calorie tracker stabilising into something Joe uses daily, the next biggest user-impact feature is bidirectional sync with Apple Health so:

- Logged meals appear in the Health app's Nutrition pane (and any third-party fitness app that reads HealthKit).
- The AI can read weight, body fat, active energy, steps, and exercise data to compute net calories and surface deficit / surplus context in chat ("You've burned 580 active kcal so far today, you've eaten 1,420 — you have ~780 left in your target.").
- An iPhone home-screen launch feels like an actual app instead of a Safari window.

PWA-on-iOS cannot read HealthKit. There is no Web standard for it and Safari does not bridge it. The shortest path from where we are now to HealthKit is wrapping the existing React PWA in a Capacitor shell.

## Approach — Capacitor

Capacitor (https://capacitorjs.com) wraps a web build into a native iOS shell. The web build (our existing Vite output) runs inside a `WKWebView`; Capacitor plugins expose native APIs (HealthKit, push notifications, file system, camera, etc.) as JS-callable functions.

Key property: **one codebase ships to both Browser and iOS.** Every time we `vite build`, the same bundle deploys to Vercel (web) and gets copied into the iOS app's `public/` (native). Browser users and iOS users see the same features the same day. No fork.

What Capacitor adds on top of the PWA:

- Native iOS app icon + launch screen
- `WKWebView` host (better than Safari for PWA quirks — no 50MB cache limit, no random tab-killing)
- Plugin bridge for HealthKit, Push Notifications, Background Fetch
- App Store distribution

## Apple Health (HealthKit) — what we get

Plugin: [`@capacitor-community/health-kit`](https://github.com/capacitor-community/health-kit). Maintained, MIT-licensed, supports both read + write of the HealthKit types we care about.

### Read (AI gains visibility into):

| HealthKit type | Use in calorie tracker |
|---|---|
| `bodyMass` | Daily weight trend; AI can ask "you logged 178 last week, current?" |
| `bodyFatPercentage` | Body composition context for protein-target sanity |
| `activeEnergyBurned` | Active calories — drives net-calorie / deficit calc |
| `basalEnergyBurned` | BMR — combined with active for total expenditure |
| `stepCount` | Activity baseline |
| `appleExerciseTime` | Workout-day vs rest-day signal |
| `dietaryWater` | If Joe wants hydration tracking later |

### Write (food we log shows up in Health app):

| HealthKit type | Source |
|---|---|
| `dietaryEnergyConsumed` | Sum of FoodEntry.Calories per write |
| `dietaryProtein` | FoodEntry.Protein_g |
| `dietaryCarbohydrates` | FoodEntry.Carbs_g |
| `dietaryFatTotal` | FoodEntry.Fat_g |

Write trigger: every `save_food_entry` / `save_food_entries` server response causes the iOS client to write the corresponding HealthKit sample(s). Idempotent — HealthKit's own dedupe on (source, timestamp, value) handles re-writes if the client retries.

## Prerequisites Joe owns

| Item | Status |
|---|---|
| Apple Developer Program membership ($99/year) | Active |
| App Store Connect access | Active (same account) |
| App ID / bundle identifier (e.g. `com.caulfieldengineering.calorietracker`) | Reserve when implementing |
| Distribution certificate + provisioning profile | Created at submit time |
| Privacy policy URL (App Store requirement once HealthKit is involved) | Needs writing — short and specific |
| Mac for Xcode build, OR Codemagic / Bitrise / GitHub Actions macOS runner for cloud build | TBD — see Build pipeline |

User prefers minimal direct iOS-dev exposure per `memory/user_profile.md`. Codemagic gives Joe a Mac in the cloud for builds + signing — pay-per-build, no Xcode learning curve required for normal release work. Initial setup (entitlements, capabilities) is a one-time cost.

## Build pipeline

```text
git push main
  ↓
Vercel builds & deploys web (existing)
  ↓
GitHub Action triggers Codemagic
  ↓
Codemagic:
  - npm install
  - vite build               (same as web)
  - npx cap copy ios         (push web build into iOS shell)
  - xcodebuild + sign        (using stored cert + profile)
  - upload to TestFlight
  ↓
TestFlight push to Joe's phone
```

Codemagic free tier: 500 minutes/month — enough for ~30-50 builds, comfortably more than the field-test cadence.

## Implementation outline

Roughly 1-2 weeks effort. Phases are sequential.

### Phase 1 — Capacitor shell (2-3 days)

```bash
npm install @capacitor/core @capacitor/cli @capacitor/ios
npx cap init "Calorie Tracker" com.caulfieldengineering.calorietracker --web-dir=dist
npm run build
npx cap add ios
npx cap copy ios
npx cap open ios
```

Then in Xcode:
- App icon (1024×1024 master, auto-generates the rest)
- Launch screen storyboard (or static image)
- Set deployment target to iOS 16 (covers ~95% of installs; HealthKit APIs we want are all pre-16)

Validate: app launches on simulator, the existing PWA renders, chat works against prod API.

### Phase 2 — HealthKit plugin install + permissions (1-2 days)

```bash
npm install @capacitor-community/health-kit
npx cap sync ios
```

In Xcode:
- Signing & Capabilities → + Capability → HealthKit
- Edit `Info.plist`: add `NSHealthShareUsageDescription` and `NSHealthUpdateUsageDescription` strings

Add a Settings panel section: "Apple Health" with toggles for Read access (per metric type) and Write access (per nutrient). First toggle triggers the system permission sheet.

Implementation note: keep all HealthKit calls behind a thin `src/lib/health.ts` adapter that no-ops on web. The web build never imports the plugin's native module — Capacitor's web fallback returns rejected promises which our adapter swallows. This means the same React code runs in Browser without polluting the web build with HealthKit-flavored errors.

### Phase 3 — Bidirectional sync (2-3 days)

Write path: hook into `seedCacheFromToolResult` in `src/pages/Chat.tsx` (it already runs on every food-entry tool result). When the platform is iOS + HealthKit write permission is granted, also call `health.writeFoodEntry(entry)`. Idempotent.

Read path: new server-side context block injected into BASE_SYSTEM when the request comes from iOS and the client passed an `appleHealthContext` field:

```text
### APPLE HEALTH CONTEXT (today, from HealthKit) ###
Weight: 178 lb (logged 2 hours ago)
Active calories burned: 412 kcal
Steps: 6,840
Apple exercise minutes: 22
```

The AI can reference this in chat: "You've eaten 1,420 today and burned 412 active + ~1,650 BMR; you're at a ~600 kcal deficit."

### Phase 4 — TestFlight + App Store submission (2-3 days)

- TestFlight beta upload (Joe + wife as internal testers)
- Submit for App Store review
- Privacy policy URL (short — explain that food data is stored in Joe's Supabase, HealthKit data stays on device, no third-party analytics)
- Apple review takes 1-3 days; HealthKit-using apps get extra scrutiny but the use case is textbook

## What this devnote does NOT cover

- Native UI components (everything stays React-rendered for now)
- Push notifications (separate devnote, depends on HealthKit landing)
- Native widgets (separate, way later)
- Android wrapper (Capacitor supports it but Joe is iOS-only for now)
- Apple Watch app (separate; Watch HealthKit data flows through phone anyway)

## Risks / open questions

- **App Store review with HealthKit**: Apple wants a "clear and obvious" health benefit and a working privacy policy. Calorie tracking with HealthKit write is exactly the textbook case so this should sail through, but allow 3-5 days buffer the first time.
- **PWA → Capacitor URL handling**: existing PWA service worker, `manifest.webmanifest`, etc. work inside Capacitor unchanged, but make sure the deep-link routing doesn't conflict with native scheme handling.
- **HealthKit on simulator is limited** — most useful testing requires a real device.
- **Two distribution channels**: web users (Vercel) still get every build; iOS users only get App Store releases. Use feature flags for anything that's iOS-only so the web build doesn't break.

## Cross-references

- Supersedes devnote #1 (iOS app wrapper) and #2 (Apple Health integration) — those were placeholders from before Joe owned the dev account.
- Related: devnote #5 (Daily weight tracking from Apple Health) — folded into the read path here.
- Architecture: `memory/architecture.md` notes the deliberate PWA-first decision. This is the planned graduation path.
