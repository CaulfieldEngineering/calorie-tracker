import { RefreshCw } from 'lucide-react'

/**
 * Shared rose-rimmed error banner with an optional Retry button
 * (devnote #83 batch 2). Replaces the inline `<div role="alert">…</div>`
 * blocks scattered across Diary / Meals / DevNotesPanel so styling and
 * retry affordances stay consistent.
 *
 * Chat doesn't use this component — its error banner has additional
 * concerns (auto-report bug-ID line, queue-paused action buttons)
 * that make it the wrong shape to share. See Chat.tsx for that
 * inline variant.
 */
interface Props {
  message: string
  /** When provided, surfaces a secondary "Retry" button on the right. */
  onRetry?: () => void
}

export function ErrorBanner({ message, onRetry }: Props) {
  return (
    <div
      role="alert"
      className="flex items-start justify-between gap-3 rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300"
    >
      <span className="min-w-0 flex-1">{message}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          // Stay focused on the textarea above (if any) when the user
          // taps Retry — matches the Send-button preventDefault pattern.
          onMouseDown={(e) => e.preventDefault()}
          className="flex shrink-0 items-center gap-1 rounded-md border border-rose-700 px-2 py-1 text-[11px] font-medium text-rose-100 hover:bg-rose-900/40"
        >
          <RefreshCw size={12} strokeWidth={2} />
          Retry
        </button>
      )}
    </div>
  )
}
