import { useCallback, useEffect, useMemo, useState } from 'react'
import { Bug, ChevronDown, ChevronRight, FileText, Lightbulb, Trash2 } from 'lucide-react'
import type { ComponentType } from 'react'
import { deleteDevNote, listDevNotes, updateDevNote } from '../lib/api'
import { ImageLightbox } from './ImageLightbox'
import type { DevNote, DevNoteStatus, NocoAttachmentMeta } from '../lib/types'

const TYPE_ICON: Record<string, ComponentType<{ size?: number; strokeWidth?: number; className?: string }>> = {
  bug: Bug,
  feature: Lightbulb,
  note: FileText,
}

const SEV_COLOR: Record<string, string> = {
  high: 'text-rose-400',
  medium: 'text-amber-400',
  low: 'text-slate-500',
}

/**
 * Buckets for the grouped list view (#135). A note's Status maps to
 * exactly one bucket. Render order is fixed: open first, then
 * resolved, then wontfix. Joe's request: stop letting 160+ resolved
 * rows drown the few that need attention.
 */
type Bucket = 'open' | 'resolved' | 'wontfix'

function bucketOf(status: DevNoteStatus | undefined): Bucket {
  if (status === 'open') return 'open'
  if (status === 'wontfix') return 'wontfix'
  // Anything else — 'fixed' / 'closed' / null / unknown — counts as
  // resolved. The UI doesn't need to distinguish fixed vs closed;
  // both are "done, hide it."
  return 'resolved'
}

const BUCKET_LABEL: Record<Bucket, string> = {
  open: 'Open',
  resolved: 'Resolved',
  wontfix: "Won't fix",
}

/**
 * Dev-notes list with filter + copy-as-markdown + per-row actions.
 *
 * #135 refactor: groups notes into Open / Resolved / Won't-fix
 * sections, sorted newest-first within each. Resolved + Won't-fix
 * sections collapse by default when the filter is set to 'all' so
 * the open work is visually dominant. Picking 'all' auto-expands
 * Resolved (Joe's UX call) so the tap-to-show flow stays one tap.
 *
 * The previous `bare={false}` standalone-card mode was dead — the
 * panel is only ever rendered inside DevNotesModal, which already
 * provides its own chrome. Dropped along with the `Wrapper` /
 * `wrapperClass` indirection.
 */
export function DevNotesPanel() {
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const [notes, setNotes] = useState<DevNote[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copyHint, setCopyHint] = useState<string | null>(null)
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
  /**
   * Per-section expand state (#135). Open is implicitly always
   * expanded (no chevron). Resolved + Won't-fix default to false on
   * mount; switching the filter to 'all' flips Resolved open (Joe's
   * spec #7) but leaves Won't-fix collapsed since it's typically
   * not what someone clicking ALL wants to see.
   */
  const [resolvedExpanded, setResolvedExpanded] = useState(false)
  const [wontfixExpanded, setWontfixExpanded] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const rows = await listDevNotes(filter === 'open' ? { status: 'open' } : {})
      setNotes(rows)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [filter])

  useEffect(() => {
    // Fire-and-forget refetch on filter change. The setState calls happen
    // asynchronously inside `load`; the lint rule still flags it because
    // the call is synchronous from the effect's perspective.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  function selectFilter(next: 'open' | 'all') {
    setFilter(next)
    if (next === 'all') {
      // #135 spec #7 — tapping ALL surfaces resolved automatically
      // so the user doesn't have to do two taps to see the thing they
      // just opted into.
      setResolvedExpanded(true)
    }
  }

  async function setStatus(id: number, status: DevNoteStatus) {
    setNotes((cur) => cur.map((n) => (n.Id === id ? { ...n, Status: status } : n)))
    try {
      await updateDevNote(id, { Status: status })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      void load()
    }
  }

  async function remove(id: number) {
    if (!confirm('Delete this note?')) return
    setNotes((cur) => cur.filter((n) => n.Id !== id))
    try {
      await deleteDevNote(id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      void load()
    }
  }

  async function copyMarkdown() {
    const openNotes = notes.filter((n) => n.Status === 'open')
    if (openNotes.length === 0) {
      setCopyHint('No open notes to copy.')
      setTimeout(() => setCopyHint(null), 2000)
      return
    }
    const md = formatAsMarkdown(openNotes)
    try {
      await navigator.clipboard.writeText(md)
      setCopyHint(`Copied ${openNotes.length} note${openNotes.length === 1 ? '' : 's'}.`)
    } catch {
      setCopyHint('Clipboard unavailable — see console.')
      console.log(md)
    }
    setTimeout(() => setCopyHint(null), 3000)
  }

  // Group + sort. Memoised so per-row click handlers don't re-bucket
  // 160+ rows every render. Within each bucket sort newest-first
  // (CreatedAt DESC) so recent activity is at the top of each
  // section.
  const buckets = useMemo(() => {
    const groups: Record<Bucket, DevNote[]> = { open: [], resolved: [], wontfix: [] }
    for (const n of notes) groups[bucketOf(n.Status)].push(n)
    for (const k of Object.keys(groups) as Bucket[]) {
      groups[k].sort((a, b) => (b.CreatedAt ?? '').localeCompare(a.CreatedAt ?? ''))
    }
    return groups
  }, [notes])

  return (
    <div>
      <div className="flex items-center justify-end gap-1">
        {(['open', 'all'] as const).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => selectFilter(v)}
            className={`rounded-md px-2.5 py-1 text-[11px] uppercase tracking-wide transition-colors ${
              filter === v ? 'bg-slate-800 text-slate-100' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            {v}
          </button>
        ))}
      </div>

      <div className="mt-3 flex items-center justify-between">
        <button
          type="button"
          onClick={() => void copyMarkdown()}
          className="rounded-md border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-slate-300 transition-colors hover:border-slate-700 hover:text-slate-100"
        >
          Copy open as Markdown
        </button>
        {copyHint && <span className="text-[11px] text-slate-500">{copyHint}</span>}
      </div>

      {error && (
        <div className="mt-3 rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {lightboxSrc && (
        <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
      )}

      <div className="mt-4 space-y-4">
        {loading && notes.length === 0 && (
          <ul className="space-y-2">
            {Array.from({ length: 3 }, (_, i) => (
              <li
                key={`s-${i}`}
                className="rounded-md border border-slate-800/60 bg-slate-950/60 p-3"
              >
                <div className="h-3 w-2/3 animate-pulse rounded bg-slate-800/60" />
                <div className="mt-2 h-2 w-1/3 animate-pulse rounded bg-slate-800/60" />
              </li>
            ))}
          </ul>
        )}
        {!loading && notes.length === 0 && (
          <div className="rounded-md border border-dashed border-slate-800 px-3 py-6 text-center text-xs text-slate-500">
            No notes. Tap the bug icon in any page header to add one.
          </div>
        )}

        {/*
          OPEN section — always expanded, no chevron. The header is
          rendered only when there are open notes OR no other
          sections to show (the "no open notes" empty state).
        */}
        {buckets.open.length > 0 && (
          <Section
            title={`${BUCKET_LABEL.open} (${buckets.open.length})`}
            tone="open"
            collapsible={false}
            expanded
            onToggle={() => undefined}
          >
            <NotesList
              notes={buckets.open}
              onSetStatus={(id, s) => void setStatus(id, s)}
              onRemove={(id) => void remove(id)}
              onOpenAttachment={setLightboxSrc}
            />
          </Section>
        )}

        {/*
          RESOLVED section — only rendered when filter='all' (open-
          filter fetch excludes them entirely). Collapsed by default
          unless the user just flipped to ALL, in which case
          selectFilter auto-expands.
        */}
        {filter === 'all' && buckets.resolved.length > 0 && (
          <Section
            title={`${BUCKET_LABEL.resolved} (${buckets.resolved.length})`}
            tone="muted"
            collapsible
            expanded={resolvedExpanded}
            onToggle={() => setResolvedExpanded((v) => !v)}
          >
            <NotesList
              notes={buckets.resolved}
              onSetStatus={(id, s) => void setStatus(id, s)}
              onRemove={(id) => void remove(id)}
              onOpenAttachment={setLightboxSrc}
            />
          </Section>
        )}

        {filter === 'all' && buckets.wontfix.length > 0 && (
          <Section
            title={`${BUCKET_LABEL.wontfix} (${buckets.wontfix.length})`}
            tone="muted"
            collapsible
            expanded={wontfixExpanded}
            onToggle={() => setWontfixExpanded((v) => !v)}
          >
            <NotesList
              notes={buckets.wontfix}
              onSetStatus={(id, s) => void setStatus(id, s)}
              onRemove={(id) => void remove(id)}
              onOpenAttachment={setLightboxSrc}
            />
          </Section>
        )}
      </div>
    </div>
  )
}

/**
 * Collapsible section wrapper (#135). The chevron + click target are
 * the entire header so it's an easy tap on mobile. `tone='muted'`
 * dims the body container slightly so the resolved + won't-fix
 * sections don't visually compete with the open list.
 */
function Section({
  title,
  tone,
  collapsible,
  expanded,
  onToggle,
  children,
}: {
  title: string
  tone: 'open' | 'muted'
  collapsible: boolean
  expanded: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  const Chevron = expanded ? ChevronDown : ChevronRight
  return (
    <section>
      {collapsible ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-xs font-semibold uppercase tracking-wide text-slate-400 transition-colors hover:bg-slate-900/40 hover:text-slate-200"
        >
          <Chevron size={14} strokeWidth={1.75} className="text-slate-500" />
          <span>{title}</span>
        </button>
      ) : (
        <div className="px-1 py-1 text-xs font-semibold uppercase tracking-wide text-slate-300">
          {title}
        </div>
      )}
      {expanded && (
        <div className={`mt-2 ${tone === 'muted' ? 'opacity-60' : ''}`}>{children}</div>
      )}
    </section>
  )
}

function NotesList({
  notes,
  onSetStatus,
  onRemove,
  onOpenAttachment,
}: {
  notes: DevNote[]
  onSetStatus: (id: number, status: DevNoteStatus) => void
  onRemove: (id: number) => void
  onOpenAttachment: (src: string) => void
}) {
  return (
    <ul className="space-y-2">
      {notes.map((n) => {
        const Icon = TYPE_ICON[n.Type] ?? FileText
        return (
          <li
            key={n.Id}
            className="rounded-md border border-slate-800/60 bg-slate-950/60 p-3"
          >
            <div className="flex items-start justify-between gap-2 sm:gap-3">
              <div className="min-w-0 flex-1">
                {/*
                  Meta line (devnote #39): flex-wrap + smaller gap so the
                  Type · Severity · Source · Status pills fall onto a
                  second line on narrow phones instead of crashing into
                  the right-side action buttons.
                */}
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] uppercase tracking-wide text-slate-500">
                  <Icon size={12} strokeWidth={1.75} className="shrink-0" />
                  <span>{n.Type}</span>
                  <span className="text-slate-700">·</span>
                  <span className={SEV_COLOR[n.Severity] ?? 'text-slate-500'}>{n.Severity}</span>
                  <span className="text-slate-700">·</span>
                  <span>{n.Source}</span>
                  {n.Status !== 'open' && (
                    <>
                      <span className="text-slate-700">·</span>
                      <span className="text-emerald-500">{n.Status}</span>
                    </>
                  )}
                </div>
                {/* break-words handles long title strings so they wrap
                    cleanly inside the (flex-1) cell instead of being
                    truncated by an upstream overflow:hidden. */}
                <div className="mt-1 break-words text-sm text-slate-100">{n.Title}</div>
                {n.Description && (
                  <div className="mt-1.5 whitespace-pre-wrap text-xs text-slate-400">
                    {n.Description}
                  </div>
                )}
                <DevNoteAttachments raw={n.Attachment} onOpen={onOpenAttachment} />
                {(n.Page || n.CreatedAt) && (
                  <div className="mt-1.5 text-[11px] text-slate-600">
                    {n.CreatedAt ? formatDate(n.CreatedAt) : ''}
                    {n.Page ? ` · ${n.Page}` : ''}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                {n.Status === 'open' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => n.Id && onSetStatus(n.Id, 'fixed')}
                      className="rounded-md border border-emerald-900/60 px-2 py-1 text-[10px] uppercase tracking-wide text-emerald-400 hover:border-emerald-800 hover:bg-emerald-950/40"
                    >
                      fixed
                    </button>
                    <button
                      type="button"
                      onClick={() => n.Id && onSetStatus(n.Id, 'wontfix')}
                      className="rounded-md border border-slate-800 px-2 py-1 text-[10px] uppercase tracking-wide text-slate-500 hover:border-slate-700 hover:text-slate-300"
                    >
                      wontfix
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => n.Id && onSetStatus(n.Id, 'open')}
                    className="rounded-md border border-slate-800 px-2 py-1 text-[10px] uppercase tracking-wide text-slate-400 hover:border-slate-700 hover:text-slate-200"
                  >
                    reopen
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => n.Id && onRemove(n.Id)}
                  aria-label="Delete note"
                  className="flex h-6 w-6 items-center justify-center rounded-md text-slate-600 hover:bg-rose-950/30 hover:text-rose-400"
                >
                  <Trash2 size={12} strokeWidth={1.75} />
                </button>
              </div>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Render NocoDB Attachment column entries (image thumbnails). Defensively
 * handles both array (modern read shape) and JSON-string (legacy) values
 * since the Attachment column was added without a forced backfill. Tap a
 * thumbnail to open the shared ImageLightbox (devnote feature #32).
 */
function DevNoteAttachments({
  raw,
  onOpen,
}: {
  raw: DevNote['Attachment']
  onOpen: (src: string) => void
}) {
  let metas: NocoAttachmentMeta[] = []
  if (Array.isArray(raw)) {
    metas = raw
  } else if (typeof raw === 'string' && raw) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) metas = parsed
    } catch {
      // ignore
    }
  }
  if (metas.length === 0) return null
  return (
    <ul className="mt-2 flex flex-wrap gap-1.5">
      {metas.map((m, i) => {
        const url = m.signedUrl ?? m.url
        if (!url) return null
        return (
          <li key={i}>
            <button
              type="button"
              onClick={() => onOpen(url)}
              aria-label={`Open ${m.title ?? 'attachment'}`}
              className="block h-12 w-12 overflow-hidden rounded-md ring-1 ring-slate-700 transition-opacity hover:opacity-90"
            >
              <img src={url} alt={m.title ?? ''} loading="lazy" className="h-full w-full object-cover" />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function formatDate(iso: string): string {
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T'))
  if (isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function formatAsMarkdown(notes: DevNote[]): string {
  const ICON: Record<string, string> = { bug: '🐛', feature: '✨', note: '📝' }
  const lines: string[] = [`# Dev notes — ${notes.length} open`, '']
  for (const n of notes) {
    lines.push(`## ${ICON[n.Type] ?? '•'} ${n.Title} (${n.Type}/${n.Severity})`)
    lines.push('')
    if (n.CreatedAt)
      lines.push(
        `*Reported ${formatDate(n.CreatedAt)} — source: ${n.Source}${
          n.Page ? `, page: ${n.Page}` : ''
        }*`,
      )
    if (n.Description) {
      lines.push('')
      lines.push(n.Description)
    }
    lines.push('')
  }
  return lines.join('\n')
}
