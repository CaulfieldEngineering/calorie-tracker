import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AuthProvider } from './contexts/AuthContext'
import { DeviceGate } from './components/DeviceGate'
import { installErrorReporter } from './lib/errorReporter'
import { initSettingsSync } from './lib/settings-sync'

// Auto-file devnotes on uncaught errors (devnote #20). No-op in local dev
// unless localStorage.dev_report=1 — see installErrorReporter for the why.
installErrorReporter()
initSettingsSync()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* #120 Phase E — AuthProvider above App so every route has
        access to useAuth(). When env vars aren't configured the
        provider is a no-op and AuthGate stays permissive, so the
        single-user fallback behaviour is preserved. */}
    <AuthProvider>
      {/* 2026-10-26 lockdown — pairs this device's API key (src/lib/device-auth.ts). */}
      <DeviceGate>
        <App />
      </DeviceGate>
    </AuthProvider>
  </StrictMode>,
)
