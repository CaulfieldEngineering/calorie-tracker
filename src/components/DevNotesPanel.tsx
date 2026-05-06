import { useEffect, useState } from 'react'
import { deleteDevNote, listDevNotes, updateDevNote } from '../lib/api'
import type { DevNote, DevNoteStatus } from '../lib/types'

const TYPE_ICON: Record<string, string> = { bug: '🐛', feature: '💡', note: '📝' }
const SEV_COLOR: Record<string, string> = {
  high: 'text-rose-400',
  medium: 'text-amber-400',
  low: 'text-slate-400',
}

export function DevNotesPanel() {
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const [notes, setNotes] = useState<DevNote[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copyHint, setCopyHint] = useState<string | null>(null)

  async function load() {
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
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter])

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
      setCopyHint(`Copied ${open.length} note${open.length === 1 ? '' : 's'} to clipboard.`)
    } catch {
      setCopyHint('Clipboard not available — see console.')
      console.log(md)
    }
    setTimeout(() => setCopyHint(null), 3000)
  }

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Dev notes</h2>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setFilter('open')}
            className={`rounded-full px-2.5 py-1 text-[11px] ${
              filter === 'open' ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300'
            }`}
          >
            open
          </button>
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`rounded-full px-2.5 py-1 text-[11px] ${
              filter === 'all' ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300'
            }`}
          >
            all
          </button>
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between">
        <button
          type="button"
          onClick={() => void copyMarkdown()}
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
        >
          Copy open as Markdown
        </button>
        {copyHint && <span className="text-[11px] text-slate-500">{copyHint}</span>}
      </div>

      {error && (
        <div className="mt-2 rounded-lg bg-red-950 px-3 py-2 text-xs text-red-300">{error}</div>
      )}

      <ul className="mt-3 space-y-2">
        {loading && <li className="text-sm text-slate-500">Loading…</li>}
        {!loading && notes.length === 0 && (
          <li className="rounded-lg border border-dashed border-slate-800 px-3 py-4 text-center text-xs text-slate-500">
            No notes. Tap the 🐛 in any page header to add one, or describe a problem in chat.
          </li>
        )}
        {notes.map((n) => (
          <li
            key={n.Id}
            className={`rounded-lg border border-slate-800 bg-slate-950 p-3 ${
              n.Status !== 'open' ? 'opacity-50' : ''
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-slate-500">
                  <span>{TYPE_ICON[n.Type] ?? '•'}</span>
                  <span>{n.Type}</span>
                  <span className="text-slate-700">·</span>
                  <span className={SEV_COLOR[n.Severity] ?? 'text-slate-400'}>{n.Severity}</span>
                  <span className="text-slate-700">·</span>
                  <span>{n.Source}</span>
                  {n.Status !== 'open' && (
                    <>
                      <span className="text-slate-700">·</span>
                      <span className="text-emerald-500">{n.Status}</span>
                    </>
                  )}
                </div>
                <div className="mt-0.5 text-sm text-slate-100">{n.Title}</div>
                {n.Description && (
                  <div className="mt-1 text-xs text-slate-400 whitespace-pre-wrap">{n.Description}</div>
                )}
                {(n.Page || n.CreatedAt) && (
                  <div className="mt-1 text-[11px] text-slate-600">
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
                      className="rounded-md bg-emerald-900/40 px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-900"
                    >
                      fixed
                    </button>
                    <button
                      type="button"
                      onClick={() => n.Id && setStatus(n.Id, 'wontfix')}
                      className="rounded-md bg-slate-800 px-2 py-1 text-[11px] text-slate-400 hover:bg-slate-700"
                    >
                      wontfix
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => n.Id && setStatus(n.Id, 'open')}
                    className="rounded-md bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
                  >
                    reopen
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => n.Id && void remove(n.Id)}
                  className="rounded-md px-2 py-1 text-[11px] text-rose-400 hover:bg-rose-900/40"
                >
                  delete
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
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
  const lines: string[] = [`# Dev notes — ${notes.length} open`, '']
  for (const n of notes) {
    lines.push(`## ${TYPE_ICON[n.Type] ?? '•'} ${n.Title} (${n.Type}/${n.Severity})`)
    lines.push('')
    if (n.CreatedAt) lines.push(`*Reported ${formatDate(n.CreatedAt)} — source: ${n.Source}${n.Page ? `, page: ${n.Page}` : ''}*`)
    if (n.Description) {
      lines.push('')
      lines.push(n.Description)
    }
    lines.push('')
  }
  return lines.join('\n')
}
