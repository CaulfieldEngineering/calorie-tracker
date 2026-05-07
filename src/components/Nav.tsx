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
  // iOS-PWA-correct bottom nav (devnote #18, third + fourth pass).
  // Pattern: outer <nav> paints its bg AND extends through the home-indicator
  // strip. Inner <ul> is the FIXED-HEIGHT touchable area; flex centering
  // inside an explicit height puts icons + labels in the visual middle of
  // the touch target.
  //
  // Padding-bottom is `max(8px, calc(env(safe-area-inset-bottom) - 12px))`:
  // we trim 12px off the system-reported safe-area inset so the buttons
  // sit closer to the home indicator (matches modern iOS tab-bar visual
  // density), while keeping a hard 8px floor so non-home-indicator
  // devices still get breathing room. The bg still extends to the screen
  // edge — only the *button row* shifts down.
  return (
    <nav
      className="shrink-0 border-t border-slate-800/60 bg-slate-950 md:hidden"
      style={{ paddingBottom: 'max(8px, calc(env(safe-area-inset-bottom) - 12px))' }}
    >
      <ul className="grid h-14 grid-cols-3">
        {TABS.map(({ to, label, Icon }) => (
          <li key={to}>
            <NavLink
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex h-full flex-col items-center justify-center gap-0.5 text-[11px] ${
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
