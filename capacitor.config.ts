import type { CapacitorConfig } from '@capacitor/cli'

/**
 * iOS shell configuration.
 *
 * server.url points the WebView at the PRODUCTION Vercel deployment, so the
 * app content updates on every `git push` with no native rebuild, no Mac,
 * no cable. The native shell only needs rebuilding when this config, the
 * app icon, or native plugins change — and that happens in GitHub Actions
 * on a macOS runner (see .github/workflows/ios-build.yml), installed OTA
 * from the phone via Safari.
 *
 * webDir is still required by the CLI; dist is what `npm run build`
 * produces. It ships inside the binary as a fallback but is never shown
 * while server.url is set.
 */
const config: CapacitorConfig = {
  appId: 'com.caulfieldengineering.calorietracker',
  appName: 'Calorie Tracker',
  webDir: 'dist',
  server: {
    url: 'https://calorie-tracker-beta-gold.vercel.app',
    allowNavigation: ['calorie-tracker-beta-gold.vercel.app'],
  },
  ios: {
    contentInset: 'never',
    backgroundColor: '#020617',
  },
}

export default config
