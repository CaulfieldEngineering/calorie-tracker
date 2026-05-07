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
  // Bottom nav, in-flow under a fixed App shell (devnote #18, seventh
  // pass). The previous attempt used `position: fixed` on the nav to
  // escape the body's `100dvh` boundary, but iOS Safari still respects
  // that boundary for fixed descendants of a constrained body. Instead
  // we anchor the WHOLE App shell with `position: fixed; inset: 0`
  // (App.tsx) — that shell covers the full layout viewport including
  // the home-indicator zone, so the in-flow nav at the bottom of the
  // shell reaches the actual screen bottom without any positional
  // tricks of its own.
  //
  // NavLinks use justify-end + pb-3 so the icons sit ~12px above the
  // screen edge — flush per Joe's spec but cleared from the iPhone
  // home-indicator pill (devnote #46). The pill is ~5px tall sitting
  // ~8px from the screen bottom; pb-3 (12px) keeps the icons above the
  // pill's top edge with a hair of slack.
  return (
    <nav className="shrink-0 border-t border-slate-800/60 bg-slate-950 md:hidden">
      <ul className="grid h-14 grid-cols-3">
        {TABS.map(({ to, label, Icon }) => (
          <li key={to}>
            <NavLink
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex h-full flex-col items-center justify-end gap-0.5 pb-3 text-[11px] ${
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
