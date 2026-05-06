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
        <main className="min-h-0 flex-1">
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
