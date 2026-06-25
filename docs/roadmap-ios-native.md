# Roadmap — Native iOS App + Apple Health Integration (devnote #119)

> **Update (2026-06-24):** The Capacitor shell, widgets, and OTA sideload
> pipeline described below are **built and shipping**. The Apple Health work is
> now in progress on `feat/apple-health-integration` and the HealthKit plugin
> decision changed (custom Swift plugin, not the community plugin named here) —
> see **`docs/APPLE_HEALTH_INTEGRATION.md`** for the authoritative design. This
> file is kept for historical context.

Status: **planned, not started.** Roadmap doc only — no code yet.

Filed: 2026-05-28. Rescoped 2026-05-28 (sideload-only — see "Distribution" below). Widgets added 2026-05-28 (see "iOS widgets" below). Devnote: #119 (Type=feature, Severity=medium, Status=open). Supersedes legacy devnotes #1 (iOS wrapper) and #2 (Apple Health).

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

## Distribution: sideload only (rescoped 2026-05-28)

**Original plan was App Store submission. Joe changed the scope to sideload-only** — no App Store, no Apple review, no public listing, no privacy-policy URL. Builds get signed with Joe's developer cert and installed directly onto registered devices.

This matters because:
- Apple HealthKit review (typically 3-5 days extra scrutiny) is no longer on the critical path.
- No privacy-policy URL needed — App Store requires one for HealthKit-using apps; sideload doesn't.
- App icon / launch screen polish can wait — there's no review screenshot or marketing copy to prepare.
- App Store Connect setup is skipped entirely.

Three sideload options, in increasing order of convenience for getting builds to Joe's wife later:

1. **Developer-signed install via Xcode/Apple Configurator** — Joe builds on a Mac, plugs in the iPhone over USB, hits run. Signed with his Apple Dev cert; profile lasts 1 year (paid account benefit). Works today, but each install requires physical connection. Good for Joe; awkward for his wife.
2. **Ad-hoc distribution** — register each tester device's UDID with the developer profile, build a signed `.ipa`, distribute via direct link / Diawi / similar. Up to 100 devices per provisioning profile. No Apple review, no Mac connection per install.
3. **TestFlight Internal Testing** — OTA distribution to up to 100 internal testers. Builds expire after 90 days; light review (typically <24h) the first time per build pipeline change. Good middle ground if Joe wants his wife to get OTA updates without physical install.

Recommend starting with option 1 for Joe's own dogfooding, then graduate to option 3 if his wife joins testing.

## Prerequisites Joe owns

| Item | Status |
|---|---|
| Apple Developer Program membership ($99/year) | **Confirmed active** — no signup needed when we start |
| App ID / bundle identifier (e.g. `com.caulfieldengineering.calorietracker`) | Reserve at start |
| iOS device(s) registered to the developer account | Joe's iPhone — add at start |
| Development / ad-hoc distribution provisioning profile | Created at start; covers sideload |
| Mac for Xcode build, OR Codemagic / Bitrise / GitHub Actions macOS runner for cloud build | TBD — see Build pipeline |

Joe prefers minimal direct iOS-dev exposure per `memory/user_profile.md`. If Joe doesn't already have a Mac handy: Codemagic gives him one in the cloud for builds + signing — pay-per-build, no Xcode learning curve required for normal release work. Sideload-only means cert + profile management is the only iOS-specific setup; the build itself is `vite build` + `npx cap sync ios` + `xcodebuild`.

## Build pipeline

Two paths depending on whether Joe wants a Mac or not.

**Local (Mac available):**
```text
git pull main → npm run build → npx cap copy ios → xcodebuild → install
```

The Xcode "Devices and Simulators" window can install signed builds onto connected iPhones in a few clicks.

**Cloud (Codemagic, no Mac):**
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
  - emit signed .ipa
  ↓
Joe downloads + installs via Apple Configurator (or distributes
ad-hoc / TestFlight if he wants OTA)
```

Codemagic free tier: 500 minutes/month — enough for ~30-50 builds, comfortably more than the dogfood cadence.

## Implementation outline

Roughly **3-5 days effort** for sideload-only delivery of Phases 1-4 (Capacitor shell + HealthKit + sideload install), revised down from the original 1-2 weeks which included App Store submission + Apple review. Widgets (Phase 5, added 2026-05-28) add 2-4 more days — see the "iOS widgets" section below for the per-widget breakdown. Phases are sequential.

### Phase 1 — Capacitor shell (1-2 days)

```bash
npm install @capacitor/core @capacitor/cli @capacitor/ios
npx cap init "Calorie Tracker" com.caulfieldengineering.calorietracker --web-dir=dist
npm run build
npx cap add ios
npx cap copy ios
npx cap open ios
```

Then in Xcode:
- App icon (1024×1024 master, auto-generates the rest) — minimum viable; can polish later since there's no review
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

### Phase 4 — Sideload install (half a day)

- Plug iPhone into the build Mac (or use Apple Configurator 2 with a `.ipa` from Codemagic).
- Trust Joe's developer cert on the device once (Settings → General → VPN & Device Management).
- Install the build; verify HealthKit permission sheet fires on first toggle in Settings.
- Re-install on every build for now. Builds signed by a paid Apple Developer account last a full year on-device (the 7-day expiry is a free-account limitation that doesn't apply here).

If Joe later wants OTA distribution to his wife, graduate Phase 4 to **TestFlight Internal Testing**: upload the same build to App Store Connect's TestFlight tab, add her email as an internal tester, she installs via the TestFlight app. Lightweight Apple review (typically <24h) the first build only; subsequent builds in the same testing group ship without review.

## iOS widgets (added 2026-05-28)

Joe added widgets to the scope after the initial filing. Widgets get their own phase (Phase 5) so the Capacitor + HealthKit core can ship first and Joe can dogfood it while widgets are built.

### Widget concepts (refine before building)

| Widget | Surface | Data | Update trigger |
|---|---|---|---|
| **Daily progress** | Home screen, small/medium | Circular calorie gauge (eaten / target / remaining) | Every log via `WidgetCenter.shared.reloadAllTimelines()` + 5-min timeline refresh |
| **Macros** | Home screen, medium | P / C / F bars vs targets for today | Same as above |
| **Last logged** | Home screen, small | Most recent FoodEntry: title, time, kcal | After every save |
| **Quick log** | Home screen, small | Tap-to-open-Chat tile that lands focus on the composer | None — pure deep link |
| **Lock screen Live Activity** *(optional, fancier)* | Lock screen + Dynamic Island | Running "calories left today" auto-updating on each log | Live Activity push via ActivityKit |

Joe will refine which of these ship in v1 — the safe minimum is Daily progress + Quick log; everything else can iterate later.

### Technical notes

- **Capacitor does NOT bundle widget support.** Widgets are pure native iOS Swift extensions built against Apple's WidgetKit framework. Capacitor's JS bridge can't reach into widget code, and widgets can't run our React bundle — they're a separate process with their own bundle and entitlements.
- **Implementation:** in the Capacitor iOS project, add a **Widget Extension target** in Xcode (`File → New → Target → Widget Extension`). Each widget is ~100–200 lines of SwiftUI.
- **Data sharing between main app and widget:** use **App Group UserDefaults**. The App Group entitlement (`group.com.caulfieldengineering.calorietracker`) gets enabled on both the main app and the widget extension; both can read/write `UserDefaults(suiteName: "group.…")`. The main app writes the current day's totals + last meal payload after each successful save; the widget reads on every timeline refresh.
- **Update cadence:** WidgetKit refreshes timelines on its own schedule (typically every 5–15 minutes, throttled by iOS based on widget usage). For instant updates after a log action, call `WidgetCenter.shared.reloadAllTimelines()` from the main app via a small Swift bridge plugin. Capacitor doesn't expose this directly so it's a custom plugin (~30 lines).
- **Deep linking from widget to app:** the Quick Log tile uses SwiftUI's `widgetURL(URL(string: "calorietracker://chat?focus=composer")!)`. The Capacitor app handles the custom scheme via `CapacitorAppDelegate.application(_:open:options:)` and routes to `/chat`. Auto-focus the textarea on arrival.
- **Lock Screen Live Activity** (if Joe wants it later): separate framework (ActivityKit, iOS 16.1+). Activity state pushes from main app or from a server-side APNs token. More involved — defer past v1.

### Effort estimate update

Previously (Phase 1-4 only): 3-5 days.

With widgets added:

| Phase | Effort |
|---|---|
| 1-4 (Capacitor shell + HealthKit + sideload) | 3-5 days |
| 5a — Daily Progress widget + App Group plumbing | 1-2 days |
| 5b — Quick Log widget + custom URL-scheme plugin | 1 day |
| 5c — Macros + Last Logged widgets | 1 day (mostly SwiftUI reuse) |
| 5d (optional) — Lock Screen Live Activity | 1-2 days |

**Total:** **5-8 days** for basic widget pack, +1-2 if Joe wants Live Activity.

### Widget-specific prereqs

All Phase 1 prereqs unchanged. New ones:

- App Group identifier reserved at Apple Developer portal (one extra config step alongside the App ID).
- App Group entitlement enabled in Xcode for both targets.
- Joe needs to register a custom URL scheme (`calorietracker://`) in `Info.plist` for deep-linking from Quick Log widget.

### Cross-references for the widget work

- WidgetKit docs: https://developer.apple.com/documentation/widgetkit
- App Groups guide: https://developer.apple.com/library/archive/documentation/Miscellaneous/Reference/EntitlementKeyReference/Chapters/EnablingAppSandbox.html#//apple_ref/doc/uid/TP40011195-CH4-SW19
- ActivityKit (for Live Activity): https://developer.apple.com/documentation/activitykit

## What this devnote does NOT cover

- Native UI components for the main app (everything stays React-rendered)
- Push notifications (separate devnote, depends on HealthKit landing)
- Android wrapper (Capacitor supports it but Joe is iOS-only)
- Apple Watch app (separate; Watch HealthKit data flows through phone anyway)
- watchOS complications (related to widgets but a separate API surface)

## Risks / open questions

- **PWA → Capacitor URL handling**: existing PWA service worker, `manifest.webmanifest`, etc. work inside Capacitor unchanged, but make sure the deep-link routing doesn't conflict with native scheme handling.
- **HealthKit on simulator is limited** — most useful testing requires a real device.
- **Two distribution channels**: web users (Vercel) still get every build automatically; iOS users only get builds when Joe explicitly sideloads. Avoid drift by using feature flags for anything that's iOS-only so the web build doesn't break, and pushing iOS sideloads at the same cadence as web ships.
- **Sideload re-install friction**: paid Dev account avoids the 7-day re-sign trap, but the wife (if added later) would need her UDID added to the provisioning profile OR a TestFlight invite. Plan for TestFlight if she joins.
- **No App Store ≠ no privacy hygiene**: even without a public privacy policy, the in-app Settings panel should still surface what HealthKit data we read and write — Joe should be able to see "this app is reading my body weight" without digging into iOS Settings.

## Cross-references

- Supersedes devnote #1 (iOS app wrapper) and #2 (Apple Health integration) — those were placeholders from before Joe owned the dev account.
- Related: devnote #5 (Daily weight tracking from Apple Health) — folded into the read path here.
- Architecture: `memory/architecture.md` notes the deliberate PWA-first decision. This is the planned graduation path.
