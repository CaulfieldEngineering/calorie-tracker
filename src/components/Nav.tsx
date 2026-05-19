import { NavLink, useLocation } from 'react-router-dom'
import { MessageSquare, BookOpen, UtensilsCrossed, Settings as SettingsIcon } from 'lucide-react'
import { useEffect, useState, type ComponentType } from 'react'
import { peekDeletions, subscribeDeletions } from '../lib/deletion-queue'
import {
  getComposerFocused,
  subscribeComposerFocus,
} from '../lib/composer-focus'
import { BugReportButton } from './BugReportButton'

interface Tab {
  to: string
  label: string
  Icon: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>
}

/**
 * How many manual diary deletions are waiting to be mentioned to the AI
 * on the next chat send (devnote #62). Drives the muted dot badge that
 * appears on the Chat tab so the user knows the AI will be informed.
 */
function useQueuedDeletionCount(): number {
  const [count, setCount] = useState(() => peekDeletions().length)
  useEffect(() => {
    const update = () => setCount(peekDeletions().length)
    return subscribeDeletions(update)
  }, [])
  return count
}

/**
 * Subscribe to the chat composer's focus state so MobileNav can hide
 * itself while the user is typing (devnote #63). Returns true when the
 * Chat textarea owns focus.
 */
function useComposerFocus(): boolean {
  const [focused, setFocused] = useState(getComposerFocused)
  useEffect(() => {
    return subscribeComposerFocus(() => setFocused(getComposerFocused()))
  }, [])
  return focused
}

// Tab order: Chat (entry point) → Diary (today) → Meals (templates) →
// Settings (everything else). Meals sits between Diary and Settings as
// per devnote #55. The 4-tab grid uses grid-cols-4 in MobileNav so the
// icons stay evenly spaced.
const TABS: Tab[] = [
  { to: '/', label: 'Chat', Icon: MessageSquare },
  { to: '/diary', label: 'Diary', Icon: BookOpen },
  { to: '/meals', label: 'Meals', Icon: UtensilsCrossed },
  { to: '/settings', label: 'Settings', Icon: SettingsIcon },
]

export function DesktopNav() {
  const queuedDeletions = useQueuedDeletionCount()
  return (
    <nav className="hidden shrink-0 border-b border-slate-800/60 bg-slate-950 md:block">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3">
        <div className="text-sm font-semibold tracking-tight text-slate-200">
          Calorie Tracker
        </div>
        <div className="flex items-center gap-3">
          <ul className="flex items-center gap-1">
            {TABS.map(({ to, label, Icon }) => (
              <li key={to}>
                <NavLink
                  to={to}
                  end={to === '/'}
                  // Diagnostic log (#94) — see MobileNav comment.
                  onClick={() => console.log('[desktop-nav] click', to)}
                  className={({ isActive }) =>
                    `flex items-center gap-2 rounded-md px-3 py-1.5 text-sm transition-colors ${
                      isActive
                        ? 'bg-slate-800 text-slate-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`
                  }
                >
                  <span className="relative inline-flex">
                    <Icon size={16} strokeWidth={1.75} />
                    {to === '/' && queuedDeletions > 0 && (
                      <DeletionBadge count={queuedDeletions} />
                    )}
                  </span>
                  <span>{label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
          {/* Bug-report button lives in the top nav row on desktop
              (devnote #91) so the otherwise near-empty PageHeader
              sub-bar can collapse. PageHeader hides its own bug
              button on md+ via md:hidden — only one rendered per
              breakpoint. */}
          <BugReportButton />
        </div>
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
  // The inner row is h-16 (64px) and the NavLinks vertically centre via
  // justify-center + py-3 — devnote #46, refined again. History:
  //   • h-14 + justify-end + pb-4: icons crammed against the top border.
  //   • h-20 + items-center + py-3: ~22px whitespace above the icons,
  //     which read as a gap below the chat composer — Joe noticed it
  //     in the post-#63 screenshot.
  //   • h-16 + items-center + py-3 (current): standard iOS tab-bar
  //     height (≈49pt). Content cluster is ~36px so 2–3px slack on each
  //     side — icons clear both edges without leaving a visible gap
  //     above them. Bottom of the icons still sits 12px above the
  //     screen edge, comfortably above the home-indicator pill.
  const queuedDeletions = useQueuedDeletionCount()
  const composerFocused = useComposerFocus()
  const location = useLocation()
  // Hide the nav entirely while the chat composer is focused (#63).
  // Returning null (vs. display:none) collapses the layout cleanly so
  // the chat scroll area absorbs the freed 64px and the composer sits
  // flush above the iOS keyboard accessory bar with no empty strip
  // between them.
  //
  // Route guard (#94): composerFocused is module-level state in
  // src/lib/composer-focus.ts. If anything unmounts the chat textarea
  // while it still owns focus, the React onBlur never fires and the
  // module flag stays stuck on `true`. Previously that hid MobileNav
  // on every subsequent page — Joe ended up "trapped on Settings"
  // because there were literally no tab buttons rendered. We only
  // suppress on /chat now: anywhere else, MobileNav always renders
  // regardless of the stuck flag.
  const onChatRoute = location.pathname === '/' || location.pathname === ''
  if (composerFocused && onChatRoute) return null
  return (
    <nav className="shrink-0 border-t border-slate-800/60 bg-slate-950 md:hidden">
      <ul className="grid h-16 grid-cols-4">
        {TABS.map(({ to, label, Icon }) => (
          <li key={to}>
            <NavLink
              to={to}
              end={to === '/'}
              // Diagnostic log (#94). Joe reported Send clicks were
              // navigating to Settings. Logging mobile-nav clicks
              // tells us whether a tap on the Settings tab itself
              // fired (vs. some programmatic navigation we haven't
              // identified). Remove once root cause is confirmed.
              onClick={() => console.log('[mobile-nav] click', to)}
              className={({ isActive }) =>
                `flex h-full flex-col items-center justify-center gap-0.5 py-3 text-[11px] ${
                  isActive ? 'text-slate-100' : 'text-slate-500'
                }`
              }
            >
              <span className="relative inline-flex">
                <Icon size={20} strokeWidth={1.75} />
                {to === '/' && queuedDeletions > 0 && (
                  <DeletionBadge count={queuedDeletions} />
                )}
              </span>
              <span>{label}</span>
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  )
}

/**
 * Muted indicator on the Chat-tab icon when manual diary deletions are
 * waiting to be mentioned to the AI on the next send (devnote #62).
 *
 * Intentionally subtle — slate-400 dot, not an alert color. The user
 * doesn't need to "do" anything; the queue auto-flushes on next chat
 * send. The dot is a quiet "the AI doesn't know about this yet" hint.
 * Single-digit count surfaces as text; 9+ becomes "9+" so the dot
 * doesn't grow.
 */
function DeletionBadge({ count }: { count: number }) {
  const label =
    count === 1
      ? '1 deletion queued for the next chat'
      : `${count} deletions queued for the next chat`
  const text = count > 9 ? '9+' : String(count)
  return (
    <span
      role="status"
      aria-label={label}
      title={label}
      className="absolute -right-1.5 -top-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-slate-700 px-1 text-[8px] font-semibold leading-none text-slate-200 ring-1 ring-slate-950"
    >
      {text}
    </span>
  )
}
