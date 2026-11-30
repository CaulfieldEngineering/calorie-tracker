import type { CapacitorConfig } from '@capacitor/cli'

/**
 * iOS shell configuration.
 *
 * server.url points the WebView at the app on Joe's mini PC (since 2026-11-30, tailnet only, HTTPS from tailscale serve; Tailscale must be on), so the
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
    url: 'https://<host>.<tailnet>.ts.net:8443',
    allowNavigation: ['<host>.<tailnet>.ts.net'],
  },
  ios: {
    contentInset: 'never',
    backgroundColor: '#020617',
  },
}

export default config
