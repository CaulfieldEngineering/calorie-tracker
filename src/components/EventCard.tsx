import { useState, type ComponentType } from 'react'
import {
  AlertTriangle,
  Bug,
  Check,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  ExternalLink,
  FileText,
  Lightbulb,
  Pencil,
  ShieldX,
  Trash2,
  WifiOff,
} from 'lucide-react'
import type { Citation, DevNote, FoodEntry, ToolErrorType, ToolResult } from '../lib/types'
import { deriveEntryTitle } from '../lib/types'
import { Markdown } from './Markdown'

interface ActionStyle {
  label: string
  ring: string
  Icon: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>
  iconColor: string
}

const ACTION_STYLE: Record<string, ActionStyle> = {
  logged: { label: 'Logged', ring: 'border-l-emerald-500', Icon: Check, iconColor: 'text-emerald-500' },
  updated: { label: 'Updated', ring: 'border-l-amber-500', Icon: Pencil, iconColor: 'text-amber-500' },
  deleted: { label: 'Deleted', ring: 'border-l-rose-500', Icon: Trash2, iconColor: 'text-rose-500' },
}

const DEVNOTE_ICON: Record<string, ComponentType<{ size?: number; strokeWidth?: number; className?: string }>> = {
  bug: Bug,
  feature: Lightbulb,
  note: FileText,
}

interface Props {
  toolName: string
  result: ToolResult
}

export function EventCard({ toolName, result }: Props) {
  if (!result.ok || !result.action) {
    // Structured tool-error card (devnote #102). When the server
    // returned a typed error, render the user_facing_hint instead
    // of the raw error string. The AI's text bubble below will say
    // something similar, but having the card show the failure
    // category up front means the user understands at a glance
    // why their tool action didn't happen.
    return <ToolErrorCard toolName={toolName} result={result} />
  }

  const action = result.action
  if (action === 'listed') return null

  if (action === 'web_search' && result.web_search) {
    // #116 — compact web-search card. Just the query + result
    // count + first-result title as a link; the AI's reply text
    // is where the actual nutrition info ends up. The card is a
    // breadcrumb that says "I looked this up", not a fully-
    // rendered SERP.
    const { query, results } = result.web_search
    const first = results[0]
    return (
      // min-w-0 max-w-full (#124) — without these the outer div grows
      // to its widest child (the result-title link), and the link's
      // `truncate` never kicks in because its containing block has no
      // width cap. min-w-0 lets flex parents shrink the card below
      // its content's natural width; max-w-full caps it at 100% of
      // the chat column.
      <div className="min-w-0 max-w-full rounded-md border border-slate-800/60 border-l-2 border-l-sky-500 bg-slate-900/60 px-3 py-2">
        <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-slate-500">
          <ExternalLink size={12} strokeWidth={1.75} className="text-sky-400" />
          <span>Web search</span>
          <span className="text-slate-700">·</span>
          <span>{results.length} result{results.length === 1 ? '' : 's'}</span>
        </div>
        {/* Query text — allow wrapping. break-words keeps a long
            unspaced query (e.g. a single long phrase) from busting
            the card width on mobile. */}
        <div className="mt-1 break-words text-sm text-slate-100">{query}</div>
        {first && (
          <a
            href={first.url}
            target="_blank"
            rel="noreferrer"
            className="mt-0.5 block max-w-full truncate text-[11px] text-sky-400 underline decoration-slate-700 hover:decoration-sky-400"
          >
            {first.title}
          </a>
        )}
      </div>
    )
  }

  if (action === 'deleted_many') {
    return <DeletedManyCard result={result} />
  }

  if (action === 'logged_many') {
    // Stack one single-entry card per logged item so the chat surface
    // stays familiar (#77). Each card uses the same emerald-rimmed
    // "Logged" style as a single save_food_entry. A trailing warning
    // strip surfaces any failed entries.
    const items = (result.entries ?? []) as FoodEntry[]
    if (items.length === 0 && !result.error) return null
    return (
      <div className="flex flex-col gap-2">
        {items.map((e, i) => (
          <EventCard
            key={e.Id ?? `bulk-${i}`}
            toolName="save_food_entry"
            result={{ ok: true, action: 'logged', entry: e }}
          />
        ))}
        {result.failed_indices && result.failed_indices.length > 0 && (
          <div className="rounded-md border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-[11px] text-amber-300">
            {result.failed_indices.length} of {items.length + result.failed_indices.length} entries failed to save — re-ask the assistant to retry just those.
          </div>
        )}
      </div>
    )
  }

  if (action === 'updated_many') {
    // Stack one single-entry "updated" card per item (#80). Same
    // visual pattern as logged_many — emerald amber-rimmed "Updated"
    // style per entry. before_entries carries the pre-update
    // snapshots so the kcal-strikethrough diff renders correctly on
    // each card.
    const items = (result.entries ?? []) as FoodEntry[]
    const befores = (result.before_entries ?? []) as FoodEntry[]
    if (items.length === 0 && !result.error) return null
    return (
      <div className="flex flex-col gap-2">
        {items.map((e, i) => (
          <EventCard
            key={e.Id ?? `bulk-upd-${i}`}
            toolName="update_food_entry"
            result={{ ok: true, action: 'updated', entry: e, before: befores[i] }}
          />
        ))}
        {result.failed_indices && result.failed_indices.length > 0 && (
          <div className="rounded-md border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-[11px] text-amber-300">
            {result.failed_indices.length} of {items.length + result.failed_indices.length} entries failed to update — re-ask the assistant to retry just those.
          </div>
        )}
      </div>
    )
  }

  if (action === 'devnote' && result.devnote) {
    const n = result.devnote as DevNote
    const Icon = DEVNOTE_ICON[n.Type] ?? FileText
    return (
      // #124 — min-w-0 max-w-full so long devnote titles can't bust
      // the card width. break-words on the title body lets long
      // single words wrap.
      <div className="min-w-0 max-w-full rounded-md border border-slate-800/60 border-l-2 border-l-sky-500 bg-slate-900/60 px-3 py-2">
        <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-slate-500">
          <Icon size={12} strokeWidth={1.75} className="text-sky-400" />
          <span>Logged dev note</span>
          <span className="text-slate-700">·</span>
          <span>{n.Type}</span>
          <span className="text-slate-700">·</span>
          <span>{n.Severity}</span>
        </div>
        <div className="mt-1 break-words text-sm text-slate-100">{n.Title}</div>
      </div>
    )
  }

  const style = ACTION_STYLE[action]
  const entry = (action === 'deleted' ? result.before : result.entry) as FoodEntry | undefined
  if (!entry || !style) return null

  const before = result.before as FoodEntry | undefined
  const calsChanged =
    action === 'updated' && before && Math.round(before.Calories ?? 0) !== Math.round(entry.Calories ?? 0)

  const citations = parseCitations(entry.Citations)

  return (
    // #124 — min-w-0 max-w-full so the card can't bust the chat
    // column width when an entry has a long Title or Description.
    <div className={`min-w-0 max-w-full rounded-md border border-slate-800/60 ${style.ring} border-l-2 bg-slate-900/60 px-3 py-2`}>
      <div className="flex items-center justify-between gap-2 text-[11px] uppercase tracking-wide text-slate-500">
        {/* min-w-0 on the inner spans so the kcal pill stays right-
            aligned even when a chain of label + time + meal would
            otherwise push it off. */}
        <span className="flex min-w-0 items-center gap-2">
          <style.Icon size={12} strokeWidth={1.75} className={style.iconColor} />
          <span>{style.label}</span>
          <span className="text-slate-700">·</span>
          <span>{formatWhen(entry.DateTime)}</span>
          <span className="text-slate-700">·</span>
          <span>{entry.Meal}</span>
        </span>
        <span className="shrink-0 font-mono text-xs tabular-nums text-slate-300">
          {calsChanged && before ? (
            <>
              <span className="text-slate-600 line-through">{Math.round(before.Calories ?? 0)}</span>{' '}
              <span className="font-semibold text-slate-100">{Math.round(entry.Calories ?? 0)}</span>{' '}
              kcal
            </>
          ) : (
            <>
              <span
                className={
                  action === 'deleted' ? 'text-slate-600 line-through' : 'font-semibold text-slate-100'
                }
              >
                {Math.round(entry.Calories ?? 0)}
              </span>{' '}
              kcal
            </>
          )}
        </span>
      </div>
      {/* Title prominent (devnote #49); Description rendered as markdown
          below when it carries info beyond the Title. Same pattern the
          Diary day-row + EntryDetailModal use, so the chat card stays
          visually consistent with the rest of the app. */}
      <EntryTitleAndDescription entry={entry} action={action} />
      <div className="mt-0.5 text-[11px] text-slate-500">
        P {Math.round(entry.Protein_g ?? 0)}g · C {Math.round(entry.Carbs_g ?? 0)}g · F{' '}
        {Math.round(entry.Fat_g ?? 0)}g
        {entry.AI_Confidence ? <> · {entry.AI_Confidence}</> : null}
      </div>
      {citations.length > 0 && action !== 'deleted' && <CitationsDisclosure citations={citations} />}
    </div>
  )
}

/**
 * Inline tool-failure card (devnote #102). Renders a category-tagged
 * "Tool failed" strip with the user_facing_hint underneath. Reduces
 * user confusion vs. just relying on the AI's text response — the
 * card makes it obvious WHICH tool failed and WHY at a glance.
 */
const ERROR_STYLE: Record<ToolErrorType, {
  label: string
  ring: string
  Icon: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>
  iconColor: string
}> = {
  throttled: { label: 'Throttled', ring: 'border-l-amber-500', Icon: AlertTriangle, iconColor: 'text-amber-500' },
  circuit_open: { label: 'Database paused', ring: 'border-l-amber-500', Icon: CircleSlash, iconColor: 'text-amber-500' },
  guardrail_rejected: { label: 'Blocked by safety check', ring: 'border-l-sky-500', Icon: ShieldX, iconColor: 'text-sky-400' },
  not_found: { label: 'Not found', ring: 'border-l-slate-500', Icon: AlertTriangle, iconColor: 'text-slate-400' },
  invalid_args: { label: 'Invalid request', ring: 'border-l-slate-500', Icon: AlertTriangle, iconColor: 'text-slate-400' },
  network: { label: 'Network issue', ring: 'border-l-rose-500', Icon: WifiOff, iconColor: 'text-rose-400' },
  unknown: { label: 'Failed', ring: 'border-l-rose-500', Icon: AlertTriangle, iconColor: 'text-rose-400' },
}

function ToolErrorCard({ toolName, result }: { toolName: string; result: ToolResult }) {
  const type: ToolErrorType = result.error_type ?? 'unknown'
  const style = ERROR_STYLE[type]
  const hint = result.user_facing_hint
  return (
    // #124 — min-w-0 max-w-full + break-words on the hint so a long
    // failure message can't push the card past the chat column.
    <div className={`min-w-0 max-w-full rounded-md border border-slate-800/60 ${style.ring} border-l-2 bg-slate-900/60 px-3 py-2`}>
      <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-slate-500">
        <style.Icon size={12} strokeWidth={1.75} className={style.iconColor} />
        <span>{style.label}</span>
        <span className="text-slate-700">·</span>
        <span className="font-mono text-[10px] text-slate-600">{toolName}</span>
      </div>
      {hint && <div className="mt-1 break-words text-sm text-slate-200">{hint}</div>}
    </div>
  )
}

/**
 * Card for delete_food_entries — bulk-delete result (devnote #65).
 *
 * Shows a single rose-rimmed card listing every removed entry by Title
 * with line-through styling, plus a footer summarising count and total
 * calories removed. Deliberately tighter than the per-row deleted card
 * so a "deleted 8 entries" turn doesn't dominate the chat.
 */
function DeletedManyCard({ result }: { result: ToolResult }) {
  const removed = (result.before_many ?? []) as FoodEntry[]
  const count = result.deleted_count ?? removed.length
  const failedIds = result.failed_ids ?? []
  if (count === 0 && failedIds.length === 0 && !result.error) return null
  const totalCals = removed.reduce((acc, e) => acc + (e.Calories ?? 0), 0)
  return (
    // #124 — min-w-0 max-w-full so the card can't bust the chat
    // column. shrink-0 on the kcal pill so it stays right-aligned
    // when the label row is constrained.
    <div className="min-w-0 max-w-full rounded-md border border-slate-800/60 border-l-2 border-l-rose-500 bg-slate-900/60 px-3 py-2">
      <div className="flex items-center justify-between gap-2 text-[11px] uppercase tracking-wide text-slate-500">
        <span className="flex min-w-0 items-center gap-2">
          <Trash2 size={12} strokeWidth={1.75} className="text-rose-500" />
          <span>Deleted</span>
          <span className="text-slate-700">·</span>
          <span>{count} {count === 1 ? 'entry' : 'entries'}</span>
        </span>
        {totalCals > 0 && (
          <span className="shrink-0 font-mono text-xs tabular-nums text-slate-600 line-through">
            {Math.round(totalCals)} kcal
          </span>
        )}
      </div>
      {removed.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-[12px] text-slate-500">
          {removed.slice(0, 8).map((e) => (
            <li key={e.Id ?? deriveEntryTitle(e)} className="truncate line-through">
              {deriveEntryTitle(e)}
            </li>
          ))}
          {removed.length > 8 && (
            <li className="text-[11px] text-slate-600">+{removed.length - 8} more</li>
          )}
        </ul>
      )}
      {failedIds.length > 0 && (
        <div className="mt-1 text-[11px] text-amber-400/80">
          {failedIds.length} failed to delete
        </div>
      )}
    </div>
  )
}

/**
 * Render the entry's Title prominently and Description as markdown
 * below it (only when Description carries additional info beyond the
 * Title). Keeps the chat-bubble card visually parallel with Diary's
 * day-row + EntryDetailModal — devnote #49.
 */
function EntryTitleAndDescription({
  entry,
  action,
}: {
  entry: FoodEntry
  // Listed/devnote actions don't render through this helper — the only
  // food-entry actions that reach it are these three.
  action: ToolResult['action']
}) {
  const title = deriveEntryTitle(entry)
  const desc = (entry.Description ?? '').trim()
  const showDesc = desc.length > 0 && desc !== title.trim()
  const struck = action === 'deleted'
  return (
    <>
      <div
        // break-words (#124) — title is capped at 50 chars by the AI
        // schema, but a long word like a brand name could still bust
        // the card width on mobile.
        className={`mt-1 break-words text-sm font-medium ${
          struck ? 'text-slate-500 line-through' : 'text-slate-100'
        }`}
      >
        {title}
      </div>
      {showDesc && (
        <div
          className={`mt-1 text-[12px] ${
            struck ? 'text-slate-600 line-through' : 'text-slate-300'
          }`}
        >
          <Markdown text={desc} />
        </div>
      )}
    </>
  )
}

function parseCitations(raw: FoodEntry['Citations']): Citation[] {
  if (!raw) return []
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

const TIER_LABEL: Record<number, string> = {
  1: 'label photo',
  2: 'menu/packaging',
  3: 'brand site',
  4: 'USDA',
  5: 'database',
  6: 'training',
}

function CitationsDisclosure({ citations }: { citations: Citation[] }) {
  const [open, setOpen] = useState(false)
  return (
    // mt-1 (4px) — was mt-1.5 (6px), which made this gap visibly larger
    // than the rest of the card (devnote #59). Vertical rhythm is now
    // consistent: 4 / 4 / 2 / 4 between title / desc / macros / citations.
    <div className="mt-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-slate-500 hover:text-slate-300"
      >
        {open ? <ChevronDown size={12} strokeWidth={1.75} /> : <ChevronRight size={12} strokeWidth={1.75} />}
        <span>{citations.length} {citations.length === 1 ? 'source' : 'sources'}</span>
      </button>
      {open && (
        <ul className="mt-1.5 space-y-1 text-[11px]">
          {citations.map((c, i) => (
            <li key={i} className="flex items-start gap-1.5 text-slate-400">
              <span className="mt-px shrink-0 rounded-sm bg-slate-800 px-1 py-0.5 text-[9px] uppercase tracking-wide text-slate-400">
                T{c.tier} {TIER_LABEL[c.tier] ?? ''}
              </span>
              <span className="min-w-0 flex-1">
                {c.url ? (
                  <a
                    href={c.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-sky-400 underline decoration-slate-700 hover:decoration-sky-400"
                  >
                    {c.title}
                    <ExternalLink size={10} strokeWidth={2} />
                  </a>
                ) : (
                  <span className="text-slate-300">{c.title}</span>
                )}
                {c.snippet ? <div className="mt-0.5 text-slate-500">{c.snippet}</div> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function formatWhen(iso: string | undefined): string {
  if (!iso) return ''
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T'))
  if (isNaN(d.getTime())) return iso
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}
