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
  // Bottom nav, flush variant (devnote #18, fifth pass — per Joe's
  // explicit instruction).
  //
  // We DELIBERATELY do not honour env(safe-area-inset-bottom) here. The
  // button row sits at the very bottom of the visible viewport; the iOS
  // home-indicator pill floats over the nav's bg (iOS handles tap-through
  // so the gesture isn't impaired). This matches the visual density Joe
  // wanted after iterating through three previous safe-area variants.
  // Inner ul keeps a small fixed bottom pad for breathing room — no
  // env() math.
  return (
    <nav
      className="shrink-0 border-t border-slate-800/60 bg-slate-950 md:hidden"
      style={{ paddingBottom: 0 }}
    >
      <ul className="grid h-14 grid-cols-3 pb-1">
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
