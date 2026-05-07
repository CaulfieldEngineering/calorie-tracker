import { NavLink } from 'react-router-dom'
import { MessageSquare, BookOpen, Settings as SettingsIcon } from 'lucide-react'
import type { ComponentType } from 'react'

interface Tab {
  to: string
  label: string
  Icon: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>
}

const TABS: Tab[] = [
  { to: '/', label: 'Chat', Icon: MessageSquare },
  { to: '/diary', label: 'Diary', Icon: BookOpen },
  { to: '/settings', label: 'Settings', Icon: SettingsIcon },
]

export function DesktopNav() {
  return (
    <nav className="hidden shrink-0 border-b border-slate-800/60 bg-slate-950 md:block">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3">
        <div className="text-sm font-semibold tracking-tight text-slate-200">
          Calorie Tracker
        </div>
        <ul className="flex items-center gap-1">
          {TABS.map(({ to, label, Icon }) => (
            <li key={to}>
              <NavLink
                to={to}
                end={to === '/'}
                className={({ isActive }) =>
                  `flex items-center gap-2 rounded-md px-3 py-1.5 text-sm transition-colors ${
                    isActive
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`
                }
              >
                <Icon size={16} strokeWidth={1.75} />
                <span>{label}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  )
}

export function MobileNav() {
  // Bottom nav, fixed-to-viewport variant (devnote #18, sixth pass).
  //
  // Earlier passes treated the nav as a flex child of the App shell; that
  // shell is bound by `height: 100dvh`, which on iOS PWA standalone
  // EXCLUDES safe-area-inset-bottom — leaving ~34px of unreachable space
  // between the nav and the actual screen bottom. No amount of internal
  // padding tweaking on the nav can reach past that boundary.
  //
  // Position-fixed against the layout viewport DOES reach the full screen
  // (with viewport-fit=cover), so the nav now floats anchored to
  // bottom: 0 of the layout viewport — actually flush with the screen
  // edge. Ancestor `<main>` reserves the corresponding height (`pb-14
  // md:pb-0` in App.tsx) so page content stays above the nav.
  //
  // NavLinks use justify-end + pb-2 so the icons sit ~8px above the
  // screen bottom — Joe wanted the buttons as flush as possible without
  // crossing into the home-indicator pill.
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-800/60 bg-slate-950 md:hidden">
      <ul className="grid h-14 grid-cols-3">
        {TABS.map(({ to, label, Icon }) => (
          <li key={to}>
            <NavLink
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex h-full flex-col items-center justify-end gap-0.5 pb-2 text-[11px] ${
                  isActive ? 'text-slate-100' : 'text-slate-500'
                }`
              }
            >
              <Icon size={20} strokeWidth={1.75} />
              <span>{label}</span>
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  )
}
