import { useEffect, useMemo, useRef, useState } from 'react'
import { Bug, Shield, Sparkles, X } from 'lucide-react'
import type { ComponentType } from 'react'
import { getChangelog } from '../lib/api'
import { useFocusTrap } from '../lib/useFocusTrap'
import type { ChangelogEntry } from '../lib/types'

interface Props {
  onClose: () => void
  /**
   * Optional floor — entries older than this ISO timestamp are
   * filtered out. Used by the first-launch auto-show to scope to
   * "what changed since you last saw the app". Omitted from the
   * Settings → "What's new" surface (shows the full 60-day window).
   */
  since?: string
  /** Optional header copy override. Defaults to "What's new". */
  title?: string
}

const TYPE_ICON: Record<ChangelogEntry['type'], ComponentType<{ size?: number; strokeWidth?: number; className?: string }>> = {
  feature: Sparkles,
  bug: Bug,
}

const TYPE_COLOR: Record<ChangelogEntry['type'], string> = {
  feature: 'text-emerald-400',
  bug: 'text-sky-400',
}

const TYPE_LABEL: Record<ChangelogEntry['type'], string> = {
  feature: 'New',
  bug: 'Fix',
}

/**
 * #144 — What's New modal.
 *
 * Reads the changelog feed (DevNotes projected server-side) and
 * renders it as a friendlier-than-DevNotes list: type icons, plain
 * "Today / Yesterday / Earlier this week / Earlier" buckets, no
 * commit SHAs, no severity badges, no Status pill.
 *
 * Two entry surfaces:
 *  1. Settings → "What's new" row (full 60-day window).
 *  2. First-launch after-update auto-popup (capped via `since` to
 *     entries created after the user's last-seen timestamp).
 */
export function WhatsNewModal({ onClose, since, title = "What's new" }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const touchStartY = useRef<number | null>(null)
  const [translateY, setTranslateY] = useState(0)
  const [entries, setEntries] = useState<ChangelogEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setError(null)
    getChangelog()
      .then((rows) => {
        if (cancelled) return
        const filtered = since
          ? rows.filter((r) => r.createdAt > since)
          : rows
        setEntries(filtered)
      })
      .catch((e) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      cancelled = true
    }
  }, [since])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])

  useFocusTrap(dialogRef, true)

  function onTouchStart(e: React.TouchEvent) {
    touchStartY.current = e.touches[0].clientY
  }
  function onTouchMove(e: React.TouchEvent) {
    if (touchStartY.current == null) return
    const dy = e.touches[0].clientY - touchStartY.current
    if (dy > 0) setTranslateY(dy)
  }
  function onTouchEnd() {
    if (translateY > 120) onClose()
    else setTranslateY(0)
    touchStartY.current = null
  }

  const buckets = useMemo(() => groupByBucket(entries ?? []), [entries])

  return (
    <div
      role="presentation"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm"
    >
      <div
        className="absolute flex items-center justify-center"
        style={{
          inset:
            'max(env(safe-area-inset-top), 5vh) 5vw max(env(safe-area-inset-bottom), 5vh) 5vw',
        }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="whats-new-modal-title"
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          style={{
            transform: `translateY(${translateY}px)`,
            transition: translateY === 0 ? 'transform 180ms ease-out' : 'none',
          }}
          className="flex max-h-full w-full max-w-md flex-col rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl outline-none"
        >
          <header className="flex items-center justify-between border-b border-slate-800/60 px-5 py-3">
            <h2
              id="whats-new-modal-title"
              className="text-sm font-semibold tracking-tight text-slate-100"
            >
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-800 hover:text-slate-300"
            >
              <X size={14} strokeWidth={2} />
            </button>
          </header>

          <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-5">
            {error && (
              <p className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                Couldn&apos;t load changelog — {error.slice(0, 140)}
              </p>
            )}

            {!error && entries === null && (
              <p className="text-center text-xs text-slate-500">Loading…</p>
            )}

            {!error && entries && entries.length === 0 && (
              <EmptyState since={since} />
            )}

            {!error && entries && entries.length > 0 && (
              <ul className="space-y-5">
                {buckets.map((bucket) => (
                  <li key={bucket.label}>
                    <h3 className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      {bucket.label}
                    </h3>
                    <ul className="space-y-2.5">
                      {bucket.items.map((entry) => {
                        const Icon = TYPE_ICON[entry.type]
                        return (
                          <li
                            key={entry.id}
                            className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-3"
                          >
                            <div className="flex items-start gap-2.5">
                              <span
                                className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-800/60 ${TYPE_COLOR[entry.type]}`}
                                aria-hidden
                              >
                                <Icon size={13} strokeWidth={2} />
                              </span>
                              <div className="min-w-0 flex-1">
                                <p className="flex items-baseline gap-2">
                                  <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
                                    {TYPE_LABEL[entry.type]}
                                  </span>
                                  <span className="truncate text-sm font-medium text-slate-100">
                                    {entry.title}
                                  </span>
                                </p>
                                {entry.summary && (
                                  <p className="mt-1 text-xs leading-snug text-slate-400">
                                    {entry.summary}
                                  </p>
                                )}
                              </div>
                            </div>
                          </li>
                        )
                      })}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <footer className="border-t border-slate-800/60 px-5 py-3 text-right">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-slate-100 px-3.5 py-1.5 text-xs font-medium text-slate-900 transition-colors hover:bg-white"
            >
              {since ? 'Got it' : 'Close'}
            </button>
          </footer>
        </div>
      </div>
    </div>
  )
}

function EmptyState({ since }: { since?: string }) {
  if (since) {
    return (
      <div className="flex flex-col items-center gap-2 py-8 text-center">
        <Shield size={20} strokeWidth={1.75} className="text-slate-600" />
        <p className="text-xs text-slate-500">
          Nothing user-facing has changed since you last opened the app.
        </p>
      </div>
    )
  }
  return (
    <div className="flex flex-col items-center gap-2 py-8 text-center">
      <Shield size={20} strokeWidth={1.75} className="text-slate-600" />
      <p className="text-xs text-slate-500">
        No recent changes in the last 60 days.
      </p>
    </div>
  )
}

interface Bucket {
  label: string
  items: ChangelogEntry[]
}

/**
 * Group entries into human buckets: Today / Yesterday / Earlier this
 * week / Last week / Earlier. Sorts within each by severity DESC then
 * by createdAt DESC. Server already sorts by createdAt DESC; we just
 * promote `high` ahead of `medium` inside each day-bucket.
 */
function groupByBucket(entries: ChangelogEntry[]): Bucket[] {
  if (entries.length === 0) return []
  const now = new Date()
  const startOfToday = startOfDay(now)
  const startOfYesterday = startOfDay(new Date(now.getTime() - 86_400_000))
  const startOfThisWeek = startOfDay(
    new Date(now.getTime() - now.getDay() * 86_400_000),
  )
  const startOfLastWeek = new Date(startOfThisWeek.getTime() - 7 * 86_400_000)

  const buckets: Record<string, ChangelogEntry[]> = {
    Today: [],
    Yesterday: [],
    'Earlier this week': [],
    'Last week': [],
    Earlier: [],
  }
  for (const entry of entries) {
    const at = new Date(entry.createdAt)
    let key: keyof typeof buckets
    if (at >= startOfToday) key = 'Today'
    else if (at >= startOfYesterday) key = 'Yesterday'
    else if (at >= startOfThisWeek) key = 'Earlier this week'
    else if (at >= startOfLastWeek) key = 'Last week'
    else key = 'Earlier'
    buckets[key].push(entry)
  }
  for (const key of Object.keys(buckets) as Array<keyof typeof buckets>) {
    buckets[key].sort((a, b) => {
      if (a.severity !== b.severity) return a.severity === 'high' ? -1 : 1
      return b.createdAt.localeCompare(a.createdAt)
    })
  }
  return (Object.keys(buckets) as Array<keyof typeof buckets>)
    .filter((k) => buckets[k].length > 0)
    .map((k) => ({ label: k, items: buckets[k] }))
}

function startOfDay(d: Date): Date {
  const out = new Date(d)
  out.setHours(0, 0, 0, 0)
  return out
}
