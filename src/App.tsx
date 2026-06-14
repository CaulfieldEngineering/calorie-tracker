import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { DesktopNav, MobileNav } from './components/Nav'
import { NativeBridges } from './components/NativeBridges'
import { CircuitBanner } from './components/CircuitBanner'
import { AuthGate } from './components/AuthGate'
import { WhatsNewAutoLauncher } from './components/WhatsNewAutoLauncher'
import { ChatPage } from './pages/Chat'
import { DiaryPage } from './pages/Diary'
import { MealsPage } from './pages/Meals'
import { SettingsPage } from './pages/Settings'
import { LoginPage } from './pages/Login'
import { AuthCallbackPage } from './pages/AuthCallback'

export default function App() {
  return (
    <BrowserRouter>
      {/*
        App shell is `position: fixed; inset: 0` so it spans the
        full layout viewport regardless of how the browser interprets
        100dvh / 100vh. iOS PWA standalone with `viewport-fit=cover`
        gives us the full screen here — no safe-area-inset-bottom
        chopped off. The in-flow MobileNav at the bottom of this
        shell therefore reaches the actual screen bottom, which is
        the seventh-pass fix for devnote #18.
      */}
      <div className="fixed inset-0 flex flex-col bg-slate-950">
        {/* Native-shell glue: widget data bridge + calorietracker://
            deep links from the home-screen widget (#144). No-op on web. */}
        <NativeBridges />
        {/* Global circuit-breaker banner (#101). Lives at the very
            top of the shell — visible on every tab while the NocoDB
            throttle storm is active. Renders nothing in normal
            operation. */}
        <CircuitBanner />
        <DesktopNav />
        {/* #144 — first-launch-after-update changelog popup. Renders
            nothing on steady-state (same SHA as last visit) or pre-auth
            routes; opens the WhatsNewModal once when the build SHA
            differs from the localStorage-stored last-seen value. */}
        <ChangelogGate />
        <main className="min-h-0 flex-1">
          <Routes>
            {/* Auth routes — unauthenticated, no AuthGate wrap.
                /login is the magic-link form; /auth/callback is
                where the magic-link redirect lands and the session
                gets finalised (#120 Phase E). */}
            <Route path="/login" element={<LoginPage />} />
            <Route path="/auth/callback" element={<AuthCallbackPage />} />

            {/* Everything else is gated. AuthGate is permissive
                when supabase env vars aren't configured so the
                live app keeps working until Joe lands Vercel env
                vars (#120 Phase E rollout). */}
            <Route path="/" element={<AuthGate><ChatPage /></AuthGate>} />
            <Route path="/diary" element={<AuthGate><DiaryPage /></AuthGate>} />
            <Route path="/meals" element={<AuthGate><MealsPage /></AuthGate>} />
            <Route path="/settings" element={<AuthGate><SettingsPage /></AuthGate>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
        <MobileNav />
      </div>
    </BrowserRouter>
  )
}

/**
 * Pre-auth route filter for the WhatsNewAutoLauncher (#144). Login
 * and the magic-link callback shouldn't be decorated with a popup —
 * the user has no context for "what's new" before they're inside the
 * app. Once they land on any other route the launcher takes over.
 */
function ChangelogGate() {
  const { pathname } = useLocation()
  if (pathname === '/login' || pathname === '/auth/callback') return null
  return <WhatsNewAutoLauncher />
}
