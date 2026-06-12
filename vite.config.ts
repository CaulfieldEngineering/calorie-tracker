// Vitest re-exports defineConfig with the test-config typing so the
// `test` block below is accepted by tsc. At runtime this is the same
// function as the one in `vite`.
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

/**
 * Build-time identifiers exposed via `define` so the running app can show
 * which deploy it's on (devnote #40). Order of precedence:
 *  1. `VERCEL_GIT_COMMIT_SHA` — set automatically by Vercel on every deploy.
 *  2. `git rev-parse --short HEAD` — handles local dev / non-Vercel builds.
 *  3. The literal "unknown" — last-resort fallback so define() never errors.
 */
function resolveSha(): string {
  if (process.env.VERCEL_GIT_COMMIT_SHA) {
    return process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7)
  }
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
  } catch {
    return 'unknown'
  }
}

function resolveVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
      version?: string
    }
    return pkg.version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

const BUILD_SHA = resolveSha()
const BUILD_TIME = new Date().toISOString()
const APP_VERSION = resolveVersion()

export default defineConfig({
  define: {
    __BUILD_SHA__: JSON.stringify(BUILD_SHA),
    __BUILD_TIME__: JSON.stringify(BUILD_TIME),
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Calorie Tracker',
        short_name: 'Calories',
        description: 'AI-powered calorie and macro tracker',
        theme_color: '#020617',
        background_color: '#020617',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512-maskable.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico}'],
        // /api is server-side; /ios is the OTA install page + signed IPA
        // artifacts — neither should ever fall back to the SPA shell.
        navigateFallbackDenylist: [/^\/api\//, /^\/ios\//],
        // skipWaiting + clientsClaim let a freshly-installed SW take
        // over the page as soon as it's ready, instead of sitting in
        // the WAITING state until every old controller has released.
        // Without this the in-app "Reload to update" button needed two
        // clicks: the first reload ran under the OLD SW and nothing
        // changed; the second picked up the new one (devnote #50).
        skipWaiting: true,
        clientsClaim: true,
      },
      devOptions: {
        enabled: true,
      },
    }),
  ],
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
  // Vitest config (devnote #83 batch 4). Smoke tests cover the
  // logic that's most likely to silently regress — deletion-queue
  // lifecycle, divider thresholds, signatureStem dedupe,
  // sanitizeDetail, message-queue ordering. Logic-heavy, not
  // component-heavy. happy-dom is fast enough for the few tests
  // that touch sessionStorage / DOM globals.
  test: {
    environment: 'happy-dom',
    // #97 widened include to api/ — the save/update guardrail
    // validator (api/_lib/tools.ts) is regression-sensitive and
    // needs unit coverage so a future tuning change doesn't reopen
    // the #84/#88 hallucination class of bugs.
    include: ['src/**/*.test.{ts,tsx}', 'api/**/*.test.ts'],
    globals: false,
  },
})
