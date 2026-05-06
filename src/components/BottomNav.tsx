import { NavLink } from 'react-router-dom'

const tabs = [
  { to: '/', label: 'Chat', icon: '💬' },
  { to: '/diary', label: 'Diary', icon: '📒' },
  { to: '/settings', label: 'Settings', icon: '⚙️' },
]

export function BottomNav() {
  return (
    <nav className="safe-bottom border-t border-slate-800 bg-slate-950/95 backdrop-blur">
      <ul className="grid grid-cols-3">
        {tabs.map((t) => (
          <li key={t.to}>
            <NavLink
              to={t.to}
              end={t.to === '/'}
              className={({ isActive }) =>
                `flex flex-col items-center justify-center gap-0.5 py-2 text-xs ${
                  isActive ? 'text-sky-400' : 'text-slate-400'
                }`
              }
            >
              <span className="text-xl leading-none">{t.icon}</span>
              <span>{t.label}</span>
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  )
}
