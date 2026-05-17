import { useCallback, useEffect, useState } from 'react'
import { Bug, FileText, Lightbulb, Trash2 } from 'lucide-react'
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
 * Dev-notes list with filter + copy-as-markdown + per-row actions.
 *
 * `bare` drops the outer card wrapper and section heading, for use
 * inside another container that already provides chrome (devnote #53 —
 * the panel now lives inside a modal in Settings, so the modal's
 * header takes over labeling and the section/card framing is dropped).
 */
export function DevNotesPanel({ bare = false }: { bare?: boolean } = {}) {
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const [notes, setNotes] = useState<DevNote[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copyHint, setCopyHint] = useState<string | null>(null)
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)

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
    const open = notes.filter((n) => n.Status === 'open')
    if (open.length === 0) {
      setCopyHint('No open notes to copy.')
      setTimeout(() => setCopyHint(null), 2000)
      return
    }
    const md = formatAsMarkdown(open)
    try {
      await navigator.clipboard.writeText(md)
      setCopyHint(`Copied ${open.length} note${open.length === 1 ? '' : 's'}.`)
    } catch {
      setCopyHint('Clipboard unavailable — see console.')
      console.log(md)
    }
    setTimeout(() => setCopyHint(null), 3000)
  }

  // When `bare`, drop the outer card and the in-section heading — the
  // surrounding container (DevNotesModal) provides those.
  const Wrapper: 'section' | 'div' = bare ? 'div' : 'section'
  const wrapperClass = bare
    ? ''
    : 'rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5'

  return (
    <Wrapper className={wrapperClass}>
      <div className="flex items-center justify-between">
        {!bare && (
          <h2 className="text-sm font-semibold tracking-tight text-slate-100">Dev Notes</h2>
        )}
        <div className={`flex items-center gap-1 ${bare ? '' : ''}`}>
          {(['open', 'all'] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setFilter(v)}
              className={`rounded-md px-2.5 py-1 text-[11px] uppercase tracking-wide transition-colors ${
                filter === v ? 'bg-slate-800 text-slate-100' : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              {v}
            </button>
          ))}
        </div>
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

      <ul className="mt-4 space-y-2">
        {loading && notes.length === 0 && (
          <>
            {Array.from({ length: 3 }, (_, i) => (
              <li
                key={`s-${i}`}
                className="rounded-md border border-slate-800/60 bg-slate-950/60 p-3"
              >
                <div className="h-3 w-2/3 animate-pulse rounded bg-slate-800/60" />
                <div className="mt-2 h-2 w-1/3 animate-pulse rounded bg-slate-800/60" />
              </li>
            ))}
          </>
        )}
        {!loading && notes.length === 0 && (
          <li className="rounded-md border border-dashed border-slate-800 px-3 py-6 text-center text-xs text-slate-500">
            No notes. Tap the bug icon in any page header to add one.
          </li>
        )}
        {notes.map((n) => {
          const Icon = TYPE_ICON[n.Type] ?? FileText
          return (
            <li
              key={n.Id}
              className={`rounded-md border border-slate-800/60 bg-slate-950/60 p-3 ${
                n.Status !== 'open' ? 'opacity-50' : ''
              }`}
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
                  <DevNoteAttachments raw={n.Attachment} onOpen={setLightboxSrc} />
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
                        onClick={() => n.Id && setStatus(n.Id, 'fixed')}
                        className="rounded-md border border-emerald-900/60 px-2 py-1 text-[10px] uppercase tracking-wide text-emerald-400 hover:border-emerald-800 hover:bg-emerald-950/40"
                      >
                        fixed
                      </button>
                      <button
                        type="button"
                        onClick={() => n.Id && setStatus(n.Id, 'wontfix')}
                        className="rounded-md border border-slate-800 px-2 py-1 text-[10px] uppercase tracking-wide text-slate-500 hover:border-slate-700 hover:text-slate-300"
                      >
                        wontfix
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => n.Id && setStatus(n.Id, 'open')}
                      className="rounded-md border border-slate-800 px-2 py-1 text-[10px] uppercase tracking-wide text-slate-400 hover:border-slate-700 hover:text-slate-200"
                    >
                      reopen
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => n.Id && void remove(n.Id)}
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
    </Wrapper>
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
