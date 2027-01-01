/** The few parts every screen is made of, and the way between screens: four tabs, and details pushed over them. */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'

export type TabName = 'chat' | 'diary' | 'meals' | 'settings'
type Nav = { tab: TabName; stack: ReactNode[] }
let nav: Nav = { tab: 'chat', stack: [] }
let subs: (() => void)[] = []
const set = (n: Nav) => { nav = n; for (const s of subs) s() }
export const useNav = () => useSyncExternalStore((f) => { subs.push(f); return () => { subs = subs.filter((x) => x !== f) } }, () => nav)
export const go = (tab: TabName) => set({ tab, stack: [] })
export const push = (screen: ReactNode) => set({ ...nav, stack: [...nav.stack, screen] })
export const pop = (n = 1) => set({ ...nav, stack: nav.stack.slice(0, Math.max(0, nav.stack.length - n)) })

export function Bar({ title, left, right }: { title: ReactNode; left?: ReactNode; right?: ReactNode }) {
  return <header className="bar"><div><div className="left">{left}</div>{typeof title === 'string' ? <h1>{title}</h1> : title}<div className="right">{right}</div></div></header>
}
let keeping = false
/** Runs a save and says so when the phone could not keep it; true once it is safe. A second tap meanwhile does nothing. */
export async function kept(save: () => Promise<unknown>): Promise<boolean> {
  if (keeping) return false
  keeping = true
  try { await save(); return true } catch { alert('The phone could not save that.'); return false } finally { keeping = false }
}
export const Back = () => <button className="icon" aria-label="Back" onClick={() => pop()}><ChevronLeft size={24} strokeWidth={1.75} /></button>

/** A detail over the tab: back by its button or by a swipe from the left edge. */
export function Screen({ title, left, right, children }: { title: string; left?: ReactNode; right?: ReactNode; children: ReactNode }) {
  const from = useRef<[number, number] | null>(null)
  return (
    <div className="screen"
      onTouchStart={(e) => { const t = e.touches[0]; from.current = !left && t.clientX < 24 ? [t.clientX, t.clientY] : null }}
      onTouchEnd={(e) => { const t = e.changedTouches[0], a = from.current; from.current = null; if (a && t.clientX - a[0] > 70 && Math.abs(t.clientY - a[1]) < 60) pop() }}>
      <Bar title={title} left={left ?? <Back />} right={right} />
      <div className="scroll"><div className="wide">{children}</div></div>
    </div>
  )
}

export const Head = ({ title, children }: { title: string; children?: ReactNode }) => <div className="head"><h2>{title}</h2>{children}</div>
export const Group = ({ children }: { children: ReactNode }) => <div className="group">{children}</div>
export function Row({ name, value, onClick, tone }: { name: ReactNode; value?: ReactNode; onClick?: () => void; tone?: 'strong' | 'good' | 'bad' }) {
  const inner = <><span className="name">{name}</span>{value !== undefined && <span className={`val ${tone ?? ''}`}>{value}</span>}{onClick && <ChevronRight size={18} strokeWidth={1.75} />}</>
  return onClick ? <button className="row" onClick={onClick}>{inner}</button> : <div className="row">{inner}</div>
}
export function Switch({ name, on, onChange }: { name: string; on: boolean; onChange: (v: boolean) => void }) {
  return <div className="row"><span className="name">{name}</span><button className="switch" role="switch" aria-checked={on} aria-label={name} onClick={() => onChange(!on)} /></div>
}
export function Field({ name, unit, ...p }: { name: string; unit?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return <div className="row"><label className={unit || p.type ? 'name' : ''} htmlFor={`f-${name}`}>{name}</label><input id={`f-${name}`} autoComplete="off" {...p} />{unit && <span className="unit">{unit}</span>}</div>
}
export function Pick<T extends string>({ name, value, options, onChange }: { name: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return <div className="row"><label htmlFor={`f-${name}`}>{name}</label><select id={`f-${name}`} value={value} onChange={(e) => onChange(e.target.value as T)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select><ChevronRight size={18} strokeWidth={1.75} /></div>
}
/** A list to choose one from, on its own screen. */
export function Choice<T extends string>({ title, value, options, onChange }: { title: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return <Screen title={title}><Group>{options.map(([v, l]) => <button key={v} className="row" aria-pressed={v === value} onClick={() => { onChange(v); pop() }}><span className="name">{l}</span>{v === value && <span className="good">✓</span>}</button>)}</Group></Screen>
}

/** A row that slides left to show Delete. */
export function Swipe({ onDelete, children }: { onDelete: () => void; children: ReactNode }) {
  const [x, setX] = useState(0)
  const start = useRef<{ x: number; y: number; from: number; side: boolean | null } | null>(null)
  const moved = useRef(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!x) return
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) setX(0) }
    document.addEventListener('touchstart', out)
    return () => document.removeEventListener('touchstart', out)
  }, [x])
  return (
    <div className="swipe" ref={box}
      onTouchStart={(e) => { const t = e.touches[0]; start.current = { x: t.clientX, y: t.clientY, from: x, side: null }; moved.current = false }}
      onTouchMove={(e) => {
        const s = start.current, t = e.touches[0]
        if (!s) return
        const dx = t.clientX - s.x, dy = t.clientY - s.y
        if (s.side === null && Math.max(Math.abs(dx), Math.abs(dy)) > 8) s.side = Math.abs(dx) > Math.abs(dy)
        if (s.side) { moved.current = true; setX(Math.max(-110, Math.min(0, s.from + dx))) }
      }}
      onTouchEnd={() => { if (start.current?.side) setX(x < -44 ? -88 : 0); start.current = null }}
      onClickCapture={(e) => { if ((e.target as HTMLElement).closest('.under')) return; if (moved.current || x) { e.stopPropagation(); e.preventDefault(); moved.current = false; if (x > -88) setX(0) } }}>
      <button className="under" style={{ visibility: x ? 'visible' : 'hidden' }} tabIndex={x ? 0 : -1} aria-hidden={!x} onClick={() => { setX(0); onDelete() }}>Delete</button>
      <div className="over" style={{ transform: x ? `translateX(${x}px)` : undefined, transition: start.current ? 'none' : 'transform .18s' }}>{children}</div>
    </div>
  )
}

export const n0 = (v: number) => Math.round(v).toLocaleString('en-US')
/** What was typed, as a number: null when empty, NaN when it is none. */
export const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(',', '.')))
