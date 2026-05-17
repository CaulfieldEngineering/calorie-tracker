/**
 * Single shared skeleton/placeholder primitive (devnote #83 batch 2).
 *
 * All page-level loaders previously rendered a bare "Loading…" string,
 * which on slow networks made the app look broken between mount and
 * first paint of data. Skeletons reserve the layout space so the user
 * sees something taking shape immediately.
 *
 * Static slate pulse — no animated shimmer (audit said animation is
 * overkill). `animate-pulse` from Tailwind ships in core so it's free.
 *
 * Usage:
 *   <Skeleton className="h-12 w-full" />
 *   <SkeletonRow />   (page-specific shapes compose this)
 */

interface SkeletonProps {
  /** Override classes — typical use is to set width/height/shape. */
  className?: string
}

export function Skeleton({ className = '' }: SkeletonProps) {
  return (
    <div
      className={`animate-pulse rounded bg-slate-800/60 ${className}`}
      aria-hidden="true"
    />
  )
}

/** A single placeholder row for list views (Diary entries, Meals). */
export function SkeletonRow() {
  return (
    <div className="flex items-center gap-3 py-3">
      <Skeleton className="h-12 w-12 shrink-0 rounded-md" />
      <div className="min-w-0 flex-1 space-y-2">
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-3 w-1/3" />
      </div>
      <Skeleton className="h-4 w-12 shrink-0" />
    </div>
  )
}

/** A list of N SkeletonRows. Used while a page's initial fetch is in flight. */
export function SkeletonList({ count = 4 }: { count?: number }) {
  return (
    <ul
      className="divide-y divide-slate-800/40"
      role="status"
      aria-label="Loading…"
      aria-live="polite"
    >
      {Array.from({ length: count }, (_, i) => (
        <li key={i}>
          <SkeletonRow />
        </li>
      ))}
    </ul>
  )
}
