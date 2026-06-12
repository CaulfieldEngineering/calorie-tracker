# iOS sideload pipeline — one-time setup

After this setup, the loop is fully hands-off:

- **App content changes** (React/API): `git push` → Vercel deploys → the iOS app
  shows them on next launch. The shell loads the production URL remotely
  (`capacitor.config.ts` → `server.url`), so no rebuild is ever needed.
- **Native shell changes** (plugins, icon, Capacitor config): push touches
  `ios/**` → GitHub Actions builds + signs the IPA on a macOS runner →
  commits it to `public/ios/` → Vercel serves it → you visit
  **https://calorie-tracker-beta-gold.vercel.app/ios/** in iPhone Safari and
  tap Install. No Mac, no cable.

The signed build is valid for **1 year** (paid Apple Developer account);
after that, re-run the workflow with a renewed certificate.

Everything below happens once, and none of it needs a Mac.

---

## 1. Register your iPhone's UDID

Ad-hoc distribution only installs on devices listed in the provisioning
profile.

1. Find the UDID: on the iPhone, Settings → General → About → tap and hold
   the serial number area, or easiest: visit https://udid.tech (or connect
   to iTunes/Finder once) — alternatively, Apple's
   [developer portal device page](https://developer.apple.com/account/resources/devices/list)
   explains options.
2. Portal: **Devices → + → iOS**, enter a name and the UDID.

## 2. Register the App IDs and App Group

Portal: **Identifiers → +**.

**a) App Group** (Identifiers → + → App Groups):
- Identifier: `group.com.caulfieldengineering.calorietracker`
- This is the shared container the home-screen widget reads app data from.

**b) Main App ID** (App IDs → App):
- Bundle ID (explicit): `com.caulfieldengineering.calorietracker`
- Description: Calorie Tracker
- Capabilities:
  - **HealthKit** ✓ — the app's entitlements file already claims it. If a
    **Background Delivery** sub-option appears, enable it too (free to
    authorize now; avoids a profile regen later).
  - **App Groups** ✓ → Configure → assign the group from (a).

**c) Widget App ID** (App IDs → App) — widgets are a separate extension
target with their own bundle ID:
- Bundle ID (explicit): `com.caulfieldengineering.calorietracker.widget`
- Description: Calorie Tracker Widget
- Capabilities: **App Groups** ✓ → assign the same group. (No HealthKit —
  the main app reads Health data and shares summaries via the group.)

## 3. Create an Apple Distribution certificate (no Mac needed)

Generate the key + CSR on this PC using Git Bash (openssl ships with Git
for Windows):

```bash
mkdir -p ~/ios-signing && cd ~/ios-signing
openssl genrsa -out dist.key 2048
openssl req -new -key dist.key -out dist.csr \
  -subj "/emailAddress=jpc.foh@gmail.com/CN=Joe Caulfield/C=US"
```

1. Portal: **Certificates → + → Apple Distribution** → upload `dist.csr`.
2. Download the resulting `distribution.cer` into `~/ios-signing`.
3. Convert to .p12 (pick a password, you'll store it as a secret):

```bash
openssl x509 -in distribution.cer -inform DER -out dist.pem
openssl pkcs12 -export -inkey dist.key -in dist.pem \
  -out dist.p12 -name "Apple Distribution" -legacy
```

(If `-legacy` errors on your openssl version, drop the flag.)

## 4. Create the ad-hoc provisioning profiles

Portal: **Profiles → + → Ad Hoc**. Create **two**, same cert + device:

**Main app:**
- App ID: `com.caulfieldengineering.calorietracker`
- Certificate: the distribution cert from step 3
- Devices: your iPhone from step 1
- **Name: `CalorieTracker AdHoc`** — must match exactly; the workflow
  references this name.

**Widget (created now so the portal work is done; used once the widget
target ships):**
- App ID: `com.caulfieldengineering.calorietracker.widget`
- Same cert + device
- **Name: `CalorieTracker Widget AdHoc`**

Download both `.mobileprovision` files into `~/ios-signing`.

## 5. Add GitHub repo secrets

Repo → Settings → Secrets and variables → Actions → New repository secret.

Base64-encode the two files first (Git Bash):

```bash
base64 -w 0 dist.p12 > dist.p12.b64
base64 -w 0 CalorieTracker_AdHoc.mobileprovision > profile.b64
base64 -w 0 CalorieTracker_Widget_AdHoc.mobileprovision > widget-profile.b64
```

| Secret | Value |
|---|---|
| `IOS_DIST_CERT_P12_BASE64` | contents of `dist.p12.b64` |
| `IOS_DIST_CERT_PASSWORD` | the .p12 password from step 3 |
| `IOS_ADHOC_PROFILE_BASE64` | contents of `profile.b64` |
| `IOS_WIDGET_PROFILE_BASE64` | contents of `widget-profile.b64` (unused until the widget target ships, but stored now) |
| `IOS_KEYCHAIN_PASSWORD` | any random string (scratch keychain on the runner) |
| `IOS_TEAM_ID` | your 10-char Team ID — portal top-right, under your name |

## 6. First build

GitHub → Actions → **iOS build (OTA)** → Run workflow. ~5 minutes later it
commits `public/ios/app.ipa` + `manifest.plist` + `version.json`, Vercel
deploys, and the install page goes live.

On the iPhone: Safari → `https://calorie-tracker-beta-gold.vercel.app/ios/`
→ **Install**. iOS shows "…would like to install Calorie Tracker" → the app
appears on the home screen.

## Annual renewal

The distribution certificate and profile expire after 1 year. Renew the
cert (steps 3–5, replacing the secrets), regenerate the profile, re-run the
workflow, reinstall from the link. The installed app keeps working until
its profile expiry date even if you don't rebuild.

## Notes

- This is ad-hoc distribution, not enterprise — no "trust this developer"
  step is needed; the device is in the profile.
- The IPA is committed to the repo (~5–10 MB per native build). Native
  builds are rare by design, so history bloat is minimal.
- HealthKit capability is already baked in: the entitlements file
  (`ios/App/App/App.entitlements`) claims `com.apple.developer.healthkit`,
  Info.plist carries the Health usage strings, and step 2 enables it on
  the App ID — so the profile you create today authorizes it. When the
  HealthKit feature gets built, it's just an npm plugin + push; no portal
  visit, no new profile, no new secrets.
- Camera and photo-library usage strings are also already in Info.plist —
  required for the chat's Take Photo / Photo Library buttons inside the
  native WebView (without them iOS kills the app on camera access).
