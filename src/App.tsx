/** The shell: four tabs that stay as they were left, and the details pushed over them. */
import { useEffect } from 'react'
import { BookOpen, MessageSquare, Settings, UtensilsCrossed } from 'lucide-react'
import { NativeBridges } from './components/NativeBridges'
import { ChatTab } from './screens/Chat'
import { DiaryTab } from './screens/Diary'
import { MealsTab } from './screens/Meals'
import { SettingsTab } from './screens/Settings'
import { go, useNav } from './ui'

const TABS = [['chat', 'Chat', MessageSquare, ChatTab], ['diary', 'Diary', BookOpen, DiaryTab], ['meals', 'Meals', UtensilsCrossed, MealsTab], ['settings', 'Settings', Settings, SettingsTab]] as const

/** The keyboard covers the page on the iPhone; the shell is made as high as what is left. */
function useKeyboard() {
  useEffect(() => {
    const v = window.visualViewport
    if (!v) return
    const fit = () => {
      // innerHeight shrinks with the keyboard in the iPhone's web view; the page's own height does not.
      const up = document.documentElement.clientHeight - v.height > 120
      document.documentElement.classList.toggle('kb', up)
      document.documentElement.style.setProperty('--vh', up ? `${v.height}px` : '100%')
      if (up) window.scrollTo(0, 0)
      document.documentElement.style.setProperty('--vt', up ? `${v.offsetTop}px` : '0px')
    }
    // A tap beside the fields puts the keyboard away, and the tabs are back. A scroll is cancelled before it is a pointerup.
    const tap = (e: PointerEvent) => {
      const el = document.activeElement
      if (el instanceof HTMLElement && el.matches('input, textarea') && e.target instanceof Element && !e.target.closest('input, textarea, select, button, a, label')) el.blur()
    }
    document.addEventListener('pointerup', tap)
    v.addEventListener('resize', fit)
    v.addEventListener('scroll', fit)
    return () => { document.removeEventListener('pointerup', tap); v.removeEventListener('resize', fit); v.removeEventListener('scroll', fit) }
  }, [])
}

export default function App() {
  const { tab, stack } = useNav()
  useKeyboard()
  return (
    <div className="shell">
      <NativeBridges />
      {/* A hidden tab is moved aside too: lying over the one in sight, it would catch the finger's scroll on the iPhone. */}
      <main className="view" style={{ overflow: 'hidden' }}>
        {TABS.map(([id, , , Tab]) => <div key={id} className="view" inert={id !== tab || stack.length > 0} style={{ position: 'absolute', inset: id === tab ? 0 : '0 -200% 0 200%', visibility: id === tab ? 'visible' : 'hidden' }}><Tab /></div>)}
        {stack.map((s, i) => <div key={i} style={{ position: 'absolute', inset: 0 }} inert={i < stack.length - 1}>{s}</div>)}
      </main>
      <nav className="tabs">{TABS.map(([id, name, Icon]) => <button key={id} aria-current={id === tab ? 'page' : undefined} onClick={() => go(id)}><Icon size={22} strokeWidth={1.75} /><span>{name}</span></button>)}</nav>
    </div>
  )
}
