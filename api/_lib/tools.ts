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
              'Short label (≤ 50 chars) for list views, e.g. "Chick-fil-A breakfast" or "Egg-and-cheese muffin". Optional — derived from description if omitted.',
          },
          description: {
            type: 'string',
            description: 'Concise prose: brand/restaurant if known, then food and key prep details. Example: "Chick-fil-A egg-and-cheese muffin meal with hash browns".',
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

function normalizeDateTime(v: unknown, fallbackIso?: string): string {
  let s = typeof v === 'string' && v.trim() ? v.trim() : (fallbackIso ?? new Date().toISOString())
  // Accept "YYYY-MM-DDTHH:mm:ss[.sssZ]" or "YYYY-MM-DD HH:mm:ss"; emit the latter.
  s = s.replace('T', ' ')
  // Strip milliseconds and trailing Z / timezone offset; NocoDB stores naive datetime.
  s = s.replace(/\.\d+/, '').replace(/Z$/, '').replace(/[+-]\d{2}:?\d{2}$/, '').trim()
  // If only a date is given, pad to seconds.
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s = `${s} 00:00:00`
  // If shorter than full datetime, return as-is and let NocoDB handle.
  return s
}

function normalizeArgs(args: Record<string, unknown>, fallbackNow?: string) {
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
  // DateTime gets special treatment: always normalize, default if missing.
  if (args.datetime !== undefined || fallbackNow !== undefined) {
    out.DateTime = normalizeDateTime(args.datetime, fallbackNow)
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
      const fields = normalizeArgs(args, ctx.clientNow)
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
      // No fallbackNow on update — only normalize datetime if explicitly set.
      const fields = normalizeArgs(rest as Record<string, unknown>)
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
