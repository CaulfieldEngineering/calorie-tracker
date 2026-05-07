import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { DesktopNav, MobileNav } from './components/Nav'
import { ChatPage } from './pages/Chat'
import { DiaryPage } from './pages/Diary'
import { SettingsPage } from './pages/Settings'

export default function App() {
  return (
    <BrowserRouter>
      <div className="flex h-full flex-col bg-slate-950">
        <DesktopNav />
        {/*
          On mobile MobileNav is `position: fixed; bottom: 0` (devnote
          #18) and lives outside the flex flow, so we reserve its
          height (h-14 = 56px) here so chat / diary / settings content
          isn't hidden under the floating nav. Disabled at md+ where
          DesktopNav already lives in-flow at the top.
        */}
        <main className="min-h-0 flex-1 pb-14 md:pb-0">
          <Routes>
            <Route path="/" element={<ChatPage />} />
            <Route path="/diary" element={<DiaryPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
        <MobileNav />
      </div>
    </BrowserRouter>
  )
}
