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

## 2. Register the App ID

Portal: **Identifiers → + → App IDs → App**.

- Bundle ID (explicit): `com.caulfieldengineering.calorietracker`
- Description: Calorie Tracker
- Capabilities: none needed yet (HealthKit gets added here later)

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

## 4. Create the ad-hoc provisioning profile

Portal: **Profiles → + → Ad Hoc**.

- App ID: `com.caulfieldengineering.calorietracker`
- Certificate: the distribution cert from step 3
- Devices: your iPhone from step 1
- **Name: `CalorieTracker AdHoc`** — must match exactly; the workflow
  references this name.

Download `CalorieTracker_AdHoc.mobileprovision` into `~/ios-signing`.

## 5. Add GitHub repo secrets

Repo → Settings → Secrets and variables → Actions → New repository secret.

Base64-encode the two files first (Git Bash):

```bash
base64 -w 0 dist.p12 > dist.p12.b64
base64 -w 0 CalorieTracker_AdHoc.mobileprovision > profile.b64
```

| Secret | Value |
|---|---|
| `IOS_DIST_CERT_P12_BASE64` | contents of `dist.p12.b64` |
| `IOS_DIST_CERT_PASSWORD` | the .p12 password from step 3 |
| `IOS_ADHOC_PROFILE_BASE64` | contents of `profile.b64` |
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
- When HealthKit lands: add the capability to the App ID (step 2),
  regenerate the profile (step 4), update the secret, add the Capacitor
  HealthKit plugin, and push — the workflow does the rest.
