import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { DesktopNav, MobileNav } from './components/Nav'
import { CircuitBanner } from './components/CircuitBanner'
import { ChatPage } from './pages/Chat'
import { DiaryPage } from './pages/Diary'
import { MealsPage } from './pages/Meals'
import { SettingsPage } from './pages/Settings'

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
        {/* Global circuit-breaker banner (#101). Lives at the very
            top of the shell — visible on every tab while the NocoDB
            throttle storm is active. Renders nothing in normal
            operation. */}
        <CircuitBanner />
        <DesktopNav />
        <main className="min-h-0 flex-1">
          <Routes>
            <Route path="/" element={<ChatPage />} />
            <Route path="/diary" element={<DiaryPage />} />
            <Route path="/meals" element={<MealsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
        <MobileNav />
      </div>
    </BrowserRouter>
  )
}
