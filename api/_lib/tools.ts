import {
  createRecord,
  deleteRecord,
  listRecords,
  tableIds,
  updateRecord,
  type NocoAttachmentMeta,
} from './nocodb.js'
import { entryLocalDate, parseClientNow, shiftDateString } from './time.js'

const MEAL_VALUES = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Drink'] as const
const CONFIDENCE_VALUES = ['low', 'medium', 'high'] as const

export const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'save_food_entry',
      description:
        'Log a new food/drink entry. Call this once you have enough info to estimate calories with at least medium confidence. For low confidence, ask one clarifying question instead of calling this. ALWAYS include at least one citation backing the estimate.',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description:
              'Short label (≤ 50 chars) for list views, in AP Title Case. Capitalize major words; lowercase short articles/prepositions/conjunctions (a/an/the/and/or/of/in/on/at/with/for/to/by/from/etc.) UNLESS first or last. Preserve brand-internal casing ("Uber Eats", "Chick-fil-A", "iPhone"). Preserve foreign-language parentheticals as written ("(Burrito de Pollo)" stays). Examples: "Uber Eats Chicken Burrito", "Garden Salad with Iceberg Lettuce", "Two Scrambled Eggs". Optional — derived from description if omitted.',
          },
          description: {
            type: 'string',
            description:
              'Light markdown for readability — NOT bloat. Lead with a sentence that bolds the dish name; bold key proportions or specifics that carry calorie-meaningful info. For multi-component meals, use a short bulleted list. Simple entries stay one sentence. Examples:\n  • "**Garden salad** with iceberg lettuce, tomato, red onion, croutons, and **~3 tbsp** blue-cheese dressing."\n  • "**Two scrambled eggs**, cooked with butter."\n  • "**Uber Eats chicken burrito** *(Burrito de Pollo)* — regular size:\\n- white rice + black beans\\n- chicken (~5 oz)\\n- cheese, sour cream, mild salsa\\n- flour tortilla"',
          },
          datetime: {
            type: 'string',
            description: 'ISO datetime "YYYY-MM-DD HH:mm:ss". Defaults to the current local time if the user did not specify.',
          },
          meal: { type: 'string', enum: MEAL_VALUES as unknown as string[] },
          calories: { type: 'number' },
          protein_g: { type: 'number' },
          carbs_g: { type: 'number' },
          fat_g: { type: 'number' },
          ai_confidence: { type: 'string', enum: CONFIDENCE_VALUES as unknown as string[] },
          attach_recent_images: {
            type: 'boolean',
            description:
              'Pull image attachments from the most recent user turn (typically a photo of the food / label / menu) onto the entry\'s Photos column. Use when the user just shared a relevant image.',
          },
          citations: {
            type: 'array',
            description:
              'Sources backing the calorie/macro estimate, ordered by quality. Tier 1 (photographed nutrition label) is highest, tier 6 (AI training knowledge alone) is lowest. ALWAYS include at least one. If only tier 6 is available, set ai_confidence to "low".',
            items: {
              type: 'object',
              properties: {
                tier: {
                  type: 'integer',
                  description:
                    '1: photographed nutrition label. 2: photographed menu/packaging. 3: brand or restaurant official page. 4: USDA FoodData Central. 5: reputable database (Cronometer, verified MyFitnessPal). 6: AI training knowledge.',
                },
                title: {
                  type: 'string',
                  description: 'Short human-readable label, e.g. "Chick-fil-A nutrition page" or "USDA FDC #173410 — egg, whole, raw".',
                },
                url: { type: 'string', description: 'URL when available (omit for tier 1/2 photo or tier 6 training).' },
                source_type: { type: 'string', description: 'Optional source category, e.g. "brand", "USDA", "training".' },
                snippet: { type: 'string', description: 'Optional short quote/excerpt supporting the numbers.' },
              },
              required: ['tier', 'title'],
            },
          },
        },
        required: ['description', 'meal', 'calories', 'protein_g', 'carbs_g', 'fat_g', 'ai_confidence', 'citations'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_food_entry',
      description:
        'Modify an existing entry. Use the entry_id from the conversation context (today\'s entries list or a prior list_entries call). Pass only the fields that change.',
      parameters: {
        type: 'object',
        properties: {
          entry_id: { type: 'number' },
          title: { type: 'string' },
          description: { type: 'string' },
          datetime: { type: 'string' },
          meal: { type: 'string', enum: MEAL_VALUES as unknown as string[] },
          calories: { type: 'number' },
          protein_g: { type: 'number' },
          carbs_g: { type: 'number' },
          fat_g: { type: 'number' },
          ai_confidence: { type: 'string', enum: CONFIDENCE_VALUES as unknown as string[] },
        },
        required: ['entry_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_food_entry',
      description: 'Remove an entry from the log entirely.',
      parameters: {
        type: 'object',
        properties: {
          entry_id: { type: 'number' },
        },
        required: ['entry_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_entries',
      description:
        'List entries from a date range. Use this when the user references something older than today or you need to find an entry not in the today\'s-entries context.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'YYYY-MM-DD inclusive' },
          to: { type: 'string', description: 'YYYY-MM-DD inclusive' },
        },
        required: ['from', 'to'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'log_devnote',
      description:
        'Log a developer note: a bug report, feature request, or general note about the app itself (NOT about food). Call this when the user describes app behavior that seems wrong/broken/missing, or proposes a feature/improvement, or wants to remember something about the app for later. Do NOT use this for calorie disagreements or food-related complaints. If the user has shared images relevant to the report (e.g. a screenshot of the bug), set attach_recent_images to true so the attached images are pulled from the most recent user turn into the devnote.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short summary, < 80 chars.' },
          description: { type: 'string', description: 'Full details of what the user said. Quote them where helpful.' },
          type: { type: 'string', enum: ['bug', 'feature', 'note'] },
          severity: { type: 'string', enum: ['low', 'medium', 'high'], description: 'For bugs: how broken. For features: how important. Default medium.' },
          attach_recent_images: {
            type: 'boolean',
            description:
              'Pull image attachments from the most recent user turn (typically a screenshot) into the devnote. Use when the report is clearly about something the user just shared visually.',
          },
        },
        required: ['title', 'type'],
      },
    },
  },
]

export interface ToolResult {
  ok: boolean
  action?: 'logged' | 'updated' | 'deleted' | 'listed' | 'devnote'
  entry?: Record<string, unknown>
  before?: Record<string, unknown>
  entries?: Record<string, unknown>[]
  devnote?: Record<string, unknown>
  error?: string
}

/**
 * Normalise a user / AI-supplied datetime to a UTC `YYYY-MM-DD HH:mm:ss`
 * string suitable for NocoDB's DateTime column.
 *
 * Critical contract (devnote #42 — 4-hour drift bug):
 *  - NocoDB tags every value we POST to a DateTime column with `+00:00`,
 *    so whatever wall-clock we emit is treated as UTC. We MUST emit UTC.
 *  - The previous version stripped the offset / `Z` and emitted the
 *    naked wall clock. That worked when the input was already UTC
 *    (e.g. `new Date().toISOString()`) but broke when the input was a
 *    local-with-offset ISO (`2026-05-07T09:08:00-04:00`) — the EDT wall
 *    clock got persisted as if it were UTC, knocking displayed times
 *    back 4 hours.
 *
 * Handling rules:
 *  1. Input has explicit TZ (`Z` or `±HH:MM`): parse directly — that's
 *     an unambiguous instant.
 *  2. Input has no TZ marker: treat as the USER's local wall clock and
 *     apply the offset from `clientNowIso` (which the client always
 *     sends as a local-with-offset ISO).
 *  3. Input is missing entirely: fall back to clientNowIso, then
 *     `new Date()` (UTC) as a last resort.
 *  4. Date-only input (`YYYY-MM-DD`): pad with `00:00:00` of the user's
 *     local timezone (offset from clientNow).
 */
function normalizeDateTime(v: unknown, clientNowIso?: string): string {
  let raw: string
  if (typeof v === 'string' && v.trim()) {
    raw = v.trim()
  } else if (clientNowIso) {
    raw = clientNowIso
  } else {
    raw = new Date().toISOString()
  }
  // Accept either separator. Date-only → midnight local.
  let s = raw.replace(' ', 'T')
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s = `${s}T00:00:00`

  let instant: Date
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    instant = new Date(s)
  } else {
    // No TZ — treat as user-local. Apply clientNow offset so the same
    // wall-clock points at the right absolute instant. If clientNow is
    // missing or unparseable we fall back to offset 0 (UTC) — better
    // than crashing, but the client should always pass clientNow.
    const offsetMin = parseClientNow(clientNowIso)?.offsetMinutes ?? 0
    const sign = offsetMin >= 0 ? '+' : '-'
    const abs = Math.abs(offsetMin)
    const oh = String(Math.floor(abs / 60)).padStart(2, '0')
    const om = String(abs % 60).padStart(2, '0')
    instant = new Date(`${s}${sign}${oh}:${om}`)
  }

  if (isNaN(instant.getTime())) {
    // Couldn't parse — return the cleaned-up string and let NocoDB say no.
    return s.replace('T', ' ').replace(/\.\d+/, '').replace(/Z$/, '').replace(/[+-]\d{2}:?\d{2}$/, '')
  }

  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${instant.getUTCFullYear()}-${pad(instant.getUTCMonth() + 1)}-${pad(instant.getUTCDate())}` +
    ` ${pad(instant.getUTCHours())}:${pad(instant.getUTCMinutes())}:${pad(instant.getUTCSeconds())}`
  )
}

/**
 * @param clientNowIso  Local-with-offset ISO from the client (used both as
 *   the offset source for naive AI-supplied datetimes and, when
 *   `defaultDateTime` is true, as the fallback when the AI didn't pass one).
 * @param defaultDateTime  Apply clientNow as the DateTime when the AI omits
 *   it. true for save_food_entry (entries without a date are invisible in
 *   the diary), false for update_food_entry (we never want to silently
 *   reset an existing row's timestamp).
 */
function normalizeArgs(
  args: Record<string, unknown>,
  clientNowIso?: string,
  defaultDateTime = false,
) {
  const map: Record<string, string> = {
    title: 'Title',
    description: 'Description',
    meal: 'Meal',
    calories: 'Calories',
    protein_g: 'Protein_g',
    carbs_g: 'Carbs_g',
    fat_g: 'Fat_g',
    ai_confidence: 'AI_Confidence',
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) {
    const key = map[k]
    if (key && v !== undefined) out[key] = v
  }
  // DateTime: always parse + emit UTC when present; only fall back to
  // clientNow when the caller asked us to default (save_food_entry).
  // Either way we pass clientNow so naive timestamps (no TZ marker) get
  // the correct offset applied — devnote #42.
  if (args.datetime !== undefined) {
    out.DateTime = normalizeDateTime(args.datetime, clientNowIso)
  } else if (defaultDateTime) {
    out.DateTime = normalizeDateTime(undefined, clientNowIso)
  }
  // Citations get JSON-serialized into the Citations LongText column.
  if (Array.isArray(args.citations) && args.citations.length > 0) {
    out.Citations = JSON.stringify(args.citations)
  }
  return out
}

export interface ToolContext {
  /** ISO datetime representing the user's current local time. */
  clientNow?: string
  /**
   * Attachment metadata for images on the most recent user turn. Available
   * to log_devnote so the assistant can file a bug with the screenshot the
   * user just shared, without re-uploading. Set in api/chat.ts after the
   * user message is persisted.
   */
  recentUserAttachments?: NocoAttachmentMeta[]
}

export async function executeTool(
  name: string,
  rawArgs: string,
  ctx: ToolContext = {},
): Promise<ToolResult> {
  let args: Record<string, unknown>
  try {
    args = JSON.parse(rawArgs || '{}')
  } catch (e) {
    return { ok: false, error: `bad arguments JSON: ${(e as Error).message}` }
  }

  const tableId = tableIds.foodEntries()

  try {
    if (name === 'save_food_entry') {
      // Always provide a DateTime — the AI is asked to pass one but doesn't
      // always; without it the entry is invisible to date-filtered Diary views.
      const fields = normalizeArgs(args, ctx.clientNow, /* defaultDateTime */ true)
      // Carry forward any food photo the user just shared. Mirrors the
      // log_devnote pattern: the chat persistence layer already uploaded
      // the image to NocoDB storage, so we reuse the metadata directly
      // rather than re-uploading.
      if (args.attach_recent_images === true && ctx.recentUserAttachments?.length) {
        fields.Photos = ctx.recentUserAttachments
      }
      const created = (await createRecord(tableId, fields)) as { Id: number }
      const fetched = await listRecords<Record<string, unknown>>(tableId, {
        where: `(Id,eq,${created.Id})`,
        limit: 1,
      })
      return { ok: true, action: 'logged', entry: fetched.list[0] ?? { Id: created.Id, ...fields } }
    }

    if (name === 'update_food_entry') {
      const id = Number(args.entry_id)
      if (!Number.isFinite(id)) return { ok: false, error: 'entry_id required' }
      const beforeList = await listRecords<Record<string, unknown>>(tableId, {
        where: `(Id,eq,${id})`,
        limit: 1,
      })
      const before = beforeList.list[0]
      const { entry_id: _entryId, ...rest } = args
      void _entryId
      // Pass clientNow so naive timestamps the AI supplies on update get
      // the correct offset. defaultDateTime is false — we never want to
      // silently reset an existing row's timestamp when the AI doesn't
      // include `datetime` in its update args.
      const fields = normalizeArgs(rest as Record<string, unknown>, ctx.clientNow)
      await updateRecord(tableId, id, fields)
      const afterList = await listRecords<Record<string, unknown>>(tableId, {
        where: `(Id,eq,${id})`,
        limit: 1,
      })
      return { ok: true, action: 'updated', before, entry: afterList.list[0] }
    }

    if (name === 'delete_food_entry') {
      const id = Number(args.entry_id)
      if (!Number.isFinite(id)) return { ok: false, error: 'entry_id required' }
      const beforeList = await listRecords<Record<string, unknown>>(tableId, {
        where: `(Id,eq,${id})`,
        limit: 1,
      })
      const before = beforeList.list[0]
      await deleteRecord(tableId, id)
      return { ok: true, action: 'deleted', before }
    }

    if (name === 'list_entries') {
      const from = String(args.from ?? '')
      const to = String(args.to ?? '')
      // Convert AI-supplied LOCAL dates into a wider UTC fetch window, then
      // post-filter by local-date-of-entry so the assistant gets the same
      // local-day view the diary uses. Without this, an evening entry
      // crosses UTC midnight and lands a day off (devnote #41).
      const offsetMinutes = parseClientNow(ctx.clientNow)?.offsetMinutes ?? 0
      const fetchFrom = from ? shiftDateString(from, -1) : ''
      const fetchTo = to ? shiftDateString(to, 1) : ''
      const where = [
        fetchFrom ? `(DateTime,ge,exactDate,${fetchFrom})` : null,
        fetchTo ? `(DateTime,le,exactDate,${fetchTo})` : null,
      ].filter(Boolean).join('~and')
      const result = await listRecords<Record<string, unknown>>(tableId, {
        where: where || undefined,
        sort: '-DateTime',
        limit: 200,
      })
      const filtered =
        from || to
          ? result.list.filter((e) => {
              const dt = typeof e.DateTime === 'string' ? e.DateTime : ''
              const local = entryLocalDate(dt, offsetMinutes)
              if (from && local < from) return false
              if (to && local > to) return false
              return true
            })
          : result.list
      return { ok: true, action: 'listed', entries: filtered }
    }

    if (name === 'log_devnote') {
      const devNoteTable = tableIds.devNotes()
      const fields: Record<string, unknown> = {
        Title: String(args.title ?? '').slice(0, 200) || 'Untitled',
        Description: String(args.description ?? ''),
        Type: ['bug', 'feature', 'note'].includes(String(args.type)) ? args.type : 'note',
        Severity: ['low', 'medium', 'high'].includes(String(args.severity)) ? args.severity : 'medium',
        Status: 'open',
        Source: 'ai',
      }
      // Carry forward any screenshot the user just shared. We re-use the
      // existing NocoDB attachment metadata rather than re-uploading — the
      // file already lives in NocoDB storage from the chat-history row.
      if (args.attach_recent_images === true && ctx.recentUserAttachments?.length) {
        fields.Attachment = ctx.recentUserAttachments
      }
      const created = (await createRecord(devNoteTable, fields)) as Record<string, unknown>
      return { ok: true, action: 'devnote', devnote: { ...fields, Id: created.Id } }
    }

    return { ok: false, error: `unknown tool: ${name}` }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Compact per-line summary for injecting today's entries into the system prompt. */
export function formatEntryLine(e: Record<string, unknown>): string {
  const id = e.Id
  const dt = String(e.DateTime ?? '')
  const meal = e.Meal ?? '—'
  const title = String(e.Title ?? '').trim()
  const desc = String(e.Description ?? '').trim()
  const label = title || desc
  const cals = e.Calories ?? 0
  const time = dt ? new Date(dt.replace(' ', 'T')).toISOString().slice(11, 16) : '--:--'
  return `entry_id=${id} | ${time} ${meal} | ${label} | ${Math.round(Number(cals))} kcal`
}
