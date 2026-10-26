import {
  createRecord,
  deleteRecord,
  escapeLikeValue,
  listAllRecords,
  listRecords,
  tableIds,
  updateRecord,
  type NocoAttachmentMeta,
} from './supabase.js'
import { entryLocalDate, entryLocalTime, localDayToUtcRange, parseClientNow } from './time.js'
import { isWebSearchConfigured, tavilySearch, type TavilySearchResponse } from './web-search.js'
import { denormalizeEscapes } from './markdown-normalize.js'

const MEAL_VALUES = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Drink'] as const
const CONFIDENCE_VALUES = ['low', 'medium', 'high'] as const

export const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'save_food_entry',
      description:
        'Log a new food/drink entry. MANDATORY (#114): every call MUST include at least one entry in the `citations` array. NO EXCEPTIONS — a call without citations is rejected. MULTI-COMPONENT meals MUST itemize components in `description`. SERVER GUARDRAIL (#88): rejects if title does not have meaningful token overlap with user\'s MOST RECENT message text.',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description:
              'Short label (≤ 50 chars), AP Title Case. Preserve brand-internal casing (e.g. "Chick-fil-A"). Optional — derived from description if omitted.',
          },
          description: {
            type: 'string',
            description:
              'Markdown. SIMPLE (1 component): one sentence, **bold the dish**. MULTI-COMPONENT: lead sentence + `**Components:**` list with `- **Name** (portion) — N kcal · PX CY FZ` bullets summing to entry totals (#114).',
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
              'MANDATORY (#114) — at least one citation per call. NO EXCEPTIONS. If only tier 6 (training) is available, set ai_confidence="low" AND include a tier-6 citation titled "AI training knowledge".',
            items: {
              type: 'object',
              properties: {
                tier: {
                  type: 'integer',
                  description:
                    '1: photo of nutrition label. 2: photo of menu/packaging. 3: brand/restaurant page. 4: USDA FDC. 5: Cronometer / verified MFP. 6: AI training.',
                },
                title: { type: 'string', description: 'Short label, e.g. "Chick-fil-A nutrition page".' },
                url: { type: 'string' },
                source_type: { type: 'string' },
                snippet: { type: 'string' },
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
      name: 'save_food_entries',
      description:
        'Log MULTIPLE entries in one call. ONLY when the user\'s MOST RECENT message names 2+ items co-mentioned there (e.g. "I had a burger and fries"). NEVER bundle items from earlier turns (#84/#88). MANDATORY (#114) per entry: `citations` + component-itemized `description` for multi-component dishes. SERVER GUARDRAIL: if MORE than 1 entry lacks token overlap with the user\'s current message, the WHOLE batch is REJECTED.',
      parameters: {
        type: 'object',
        properties: {
          entries: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                description: { type: 'string' },
                datetime: { type: 'string', description: 'ISO "YYYY-MM-DD HH:mm:ss". Defaults to now.' },
                meal: { type: 'string', enum: MEAL_VALUES as unknown as string[] },
                calories: { type: 'number' },
                protein_g: { type: 'number' },
                carbs_g: { type: 'number' },
                fat_g: { type: 'number' },
                ai_confidence: { type: 'string', enum: CONFIDENCE_VALUES as unknown as string[] },
                citations: {
                  type: 'array',
                  description: 'Required per entry — same shape as save_food_entry.citations.',
                  items: {
                    type: 'object',
                    properties: {
                      tier: { type: 'integer' },
                      title: { type: 'string' },
                      url: { type: 'string' },
                      source_type: { type: 'string' },
                      snippet: { type: 'string' },
                    },
                    required: ['tier', 'title'],
                  },
                },
              },
              required: ['description', 'meal', 'calories', 'protein_g', 'carbs_g', 'fat_g', 'ai_confidence', 'citations'],
            },
          },
          attach_recent_images: {
            type: 'boolean',
            description: 'Attach recent-turn images to ALL entries in this batch (e.g. tray photo covering several items).',
          },
        },
        required: ['entries'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_food_entry',
      description:
        'Modify a SINGLE entry by entry_id. Pass only changed fields. #114: if changing macros, MUST include fresh `citations`. SERVER GUARDRAIL (#88): if renaming title, the new title must have token overlap with user\'s current message. For 2+ updates in one message, use update_food_entries.',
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
          citations: {
            type: 'array',
            description: 'REQUIRED when any macro changes (#114). Same shape as save_food_entry.citations.',
          },
        },
        required: ['entry_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_food_entries',
      description:
        'Bulk-update entries. Use for 2+ changes in one message ("move these to yesterday\'s dinner", "bump these by 50"). Each item: entry_id + changed fields only. #114: if changing macros on an item, MUST include fresh `citations` on it. SERVER GUARDRAIL (#88): same current-message-only rule as save_food_entries for title renames.',
      parameters: {
        type: 'object',
        properties: {
          entries: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              properties: {
                entry_id: { type: 'number' },
                title: { type: 'string' },
                description: { type: 'string' },
                datetime: { type: 'string', description: 'ISO "YYYY-MM-DD HH:mm:ss". Set date here to move to another day.' },
                meal: { type: 'string', enum: MEAL_VALUES as unknown as string[] },
                calories: { type: 'number' },
                protein_g: { type: 'number' },
                carbs_g: { type: 'number' },
                fat_g: { type: 'number' },
                ai_confidence: { type: 'string', enum: CONFIDENCE_VALUES as unknown as string[] },
                citations: {
                  type: 'array',
                  description: 'REQUIRED when this item changes any macro field (#114).',
                },
              },
              required: ['entry_id'],
            },
          },
        },
        required: ['entries'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_food_entry',
      description: 'Remove a SINGLE entry. For 2+, use delete_food_entries.',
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
      name: 'delete_food_entries',
      description:
        'Bulk-delete entries by ID. Use for "delete all the X" / "remove those" / multi-row cleanups. Combine with list_entries first to find candidates by name. Returns the deleted rows.',
      parameters: {
        type: 'object',
        properties: {
          entry_ids: {
            type: 'array',
            items: { type: 'number' },
            description: 'IDs to remove. Duplicates deduped server-side.',
          },
        },
        required: ['entry_ids'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_entries',
      description:
        'List entries from a date range. Use this when the user references something older than today or you need to find an entry not in the today\'s-entries context. Dates are the USER\'S LOCAL calendar days — derive them from the "Today is <weekday>, YYYY-MM-DD" line in the system prompt, never from a date mentioned earlier in the chat. Each returned entry carries local_date + local_time (the user\'s clock); group and describe entries by local_date, NOT by the raw UTC DateTime field.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'YYYY-MM-DD inclusive, user-local calendar day' },
          to: { type: 'string', description: 'YYYY-MM-DD inclusive, user-local calendar day' },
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
        'Log a bug report, feature request, or note about the APP itself (not food). Do NOT use for calorie disagreements. Set attach_recent_images=true when the user just shared a relevant screenshot.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short summary, < 80 chars.' },
          description: { type: 'string', description: 'Full details; quote the user where helpful.' },
          type: { type: 'string', enum: ['bug', 'feature', 'note'] },
          severity: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Default medium.' },
          attach_recent_images: { type: 'boolean' },
        },
        required: ['title', 'type'],
      },
    },
  },
  // ───── Saved-Meal tools (devnote #55) ─────────────────────────────
  {
    type: 'function',
    function: {
      name: 'list_saved_meals',
      description:
        'List saved-meal TEMPLATES (Meals table, distinct from FoodEntries). Use for "log my usual X" or "what meals do I have saved". Returns id + title + description + macros + usage count.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Fuzzy filter on Title/Description/Tags.' },
          sort: {
            type: 'string',
            enum: ['recent', 'usage'],
            description: '"recent" (default) by CreatedAt; "usage" by UsageCount.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_meal',
      description:
        'Create a saved-meal template. Use when the user says "save this as a meal" / "save my usual lunch". Pass source_entry_id to seed title/description/macros from an existing FoodEntry ("save my last lunch as a meal").',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'AP Title Case (≤ 50 chars).' },
          description: { type: 'string', description: 'Light markdown, same style as save_food_entry.' },
          kcal: { type: 'number' },
          p: { type: 'number' },
          c: { type: 'number' },
          f: { type: 'number' },
          tags: { type: 'string', description: 'Comma-separated, e.g. "salad,lunch".' },
          source_entry_id: {
            type: 'number',
            description: 'FoodEntry.Id to inherit Title/Description/macros where args are missing.',
          },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'log_saved_meal',
      description:
        "Log a saved meal as a fresh FoodEntry; bumps UsageCount. No modifier → server copies Title/Description/macros as-is. WITH a modifier (scaling like 'half'/'×2' or ingredient changes like 'no cheese'/'extra avocado'): YOU do the math — read the meal's description, compute adjusted macros, and pass title/description/calories/protein_g/carbs_g/fat_g overrides. Vague modifier → ai_confidence='low'. Example: 'usual salad with 50% more dressing' → pass modifier + adjusted title 'Garden Salad (more dressing)' + recomputed macros.",
      parameters: {
        type: 'object',
        properties: {
          meal_id: { type: 'number' },
          modifier: {
            type: 'string',
            description: 'Free-form change ("with 50% more dressing", "no cheese", "had two"). Pair with override params below.',
          },
          meal_type: {
            type: 'string',
            enum: MEAL_VALUES as unknown as string[],
            description: 'Defaults to inferred-from-time.',
          },
          at_time: { type: 'string', description: 'ISO local. Defaults to now.' },
          title: { type: 'string', description: 'Override Title (typically saved title + parenthetical, e.g. "Salad (no cheese)").' },
          description: { type: 'string', description: 'Override description reflecting the modifier inline.' },
          calories: { type: 'number' },
          protein_g: { type: 'number' },
          carbs_g: { type: 'number' },
          fat_g: { type: 'number' },
          ai_confidence: { type: 'string', enum: CONFIDENCE_VALUES as unknown as string[] },
        },
        required: ['meal_id'],
      },
    },
  },
  // ───── web_search (devnote #116) ──────────────────────────────────
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Tavily web search for authoritative nutrition data (restaurant menus, brand labels, "look it up" requests). ALWAYS cite the URLs you use in the resulting save/update citations. DO NOT use for USDA basics. DO NOT chain multiple searches for the same query.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Specific query — include brand + "nutrition" or "calories". E.g. "Chick-fil-A grilled chicken sandwich calories".',
          },
          max_results: { type: 'integer', description: '1-5. Default 5.' },
        },
        required: ['query'],
      },
    },
  },
]

/**
 * Stable categorisation of tool-execution failures (devnote #102).
 * Mirrored in src/lib/types.ts for client rendering. AI sees this
 * field and follows the explicit policy in BASE_SYSTEM:
 *   - throttled / circuit_open → do NOT retry the same tool;
 *     explain the situation to the user.
 *   - guardrail_rejected → explain the specific rejection.
 *   - not_found → ask the user which entry they meant.
 *   - invalid_args → apologise + ask for clarification.
 *   - network / unknown → generic "try again later".
 */
export type ToolErrorType =
  | 'throttled'
  | 'circuit_open'
  | 'guardrail_rejected'
  | 'not_found'
  | 'invalid_args'
  | 'network'
  | 'unknown'

export interface ToolResult {
  ok: boolean
  /** Failure category — only present when ok=false. */
  error_type?: ToolErrorType
  /** Short message intended for the user's next chat-bubble. */
  user_facing_hint?: string
  action?:
    | 'logged'
    | 'logged_many'
    | 'updated'
    | 'updated_many'
    | 'deleted'
    | 'deleted_many'
    | 'listed'
    | 'devnote'
    | 'meal_saved'
    | 'meal_logged'
    | 'meals_listed'
    | 'web_search'
  entry?: Record<string, unknown>
  before?: Record<string, unknown>
  entries?: Record<string, unknown>[]
  /** save_food_entries / update_food_entries: how many rows actually got written. */
  logged_count?: number
  /** save_food_entries / update_food_entries: per-index failure detail (1-based positions). */
  failed_indices?: number[]
  /** delete_food_entries: snapshots of every row that was removed. */
  before_many?: Record<string, unknown>[]
  /** update_food_entries: snapshots of every row BEFORE update (parallel to `entries` after-state). */
  before_entries?: Record<string, unknown>[]
  /** update_food_entries: how many rows actually got updated. */
  updated_count?: number
  /** delete_food_entries: how many rows actually got deleted. */
  deleted_count?: number
  /** delete_food_entries: per-id failure detail, if any. */
  failed_ids?: number[]
  devnote?: Record<string, unknown>
  /** save_meal result. */
  meal?: Record<string, unknown>
  /** list_saved_meals result. */
  meals?: Record<string, unknown>[]
  /** Free-form note surfaced to the chat (e.g. "scaled by 1.5x"). */
  note?: string
  /** web_search result (devnote #116). */
  web_search?: TavilySearchResponse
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
export function normalizeDateTime(v: unknown, clientNowIso?: string): string {
  let raw: string
  if (typeof v === 'string' && v.trim()) {
    raw = v.trim()
  } else if (clientNowIso) {
    raw = clientNowIso
  } else {
    // Last-resort fallback — server UTC. The client ALWAYS sends
    // clientNow on chat requests (src/lib/api.ts postChat), so
    // reaching this branch means either: (a) a non-chat code path
    // forgot to thread clientNow through, or (b) the client bundle
    // is stale. Loud log so the next regression is visible in
    // Vercel logs immediately (devnote #84 — wrong-time was one
    // of the hallucination symptoms).
    console.warn(
      '[normalizeDateTime] no datetime arg and no clientNowIso — falling back to server UTC. This is a bug; the chat client should always send clientNow.',
    )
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
export function normalizeArgs(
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
  // Fields the model authors as markdown — strip literal escape sequences
  // before persistence (#122). Title is plain text but the AI sometimes
  // sneaks `\n` into it (rare but seen) so it's covered too.
  const MARKDOWN_FIELDS = new Set(['Title', 'Description'])
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) {
    const key = map[k]
    if (key && v !== undefined) {
      out[key] = typeof v === 'string' && MARKDOWN_FIELDS.has(key) ? denormalizeEscapes(v) : v
    }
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

// ─── MEAL-JSON REGRESSION GUARD (2026-07-17) ────────────────────────────
//
// Symptom (Joe): meals log as "0 kcal, snack" — actually Meal/Calories/all
// macros persisted as NULL, only Title + a garbled Description survived.
//
// ROOT CAUSE (confirmed against prod ChatHistory #1231/#1235): the model
// (observed on Haiku 4.5) sometimes emits the CLOSING quote of the
// `description` value as an escaped `\"` instead of a plain `"`. That escape
// swallows the ENTIRE remainder of the arguments object — `meal`,
// `calories`, every macro, `citations` — into the description string. The
// arguments still `JSON.parse` cleanly (structurally valid JSON), so no
// error is thrown, but the parsed object has ONLY { title, description }.
// normalizeArgs then writes just Title + Description → a null-macro row.
//
// The fix is two layers, both here (executeTool is the single write choke
// point). NB Joe's guardrail: NEVER silently default to 0 kcal + snack —
// either salvage the real values or reject so the model retries.

const MEAL_SET: ReadonlySet<string> = new Set(MEAL_VALUES)

/**
 * Layer 1 — salvage. The swallowed fields are still present verbatim inside
 * `description`, e.g.
 *   `**Real desc.**", "meal": "Lunch", "calories": 660, ... , "citations": [ … ]`
 * (the quotes un-escaped by the successful JSON.parse of the arguments), so
 * we reconstruct the intended object deterministically: split the
 * description at the first `", "<field>":` boundary, treat the prefix as the
 * real description, and re-parse the swallowed tail as the missing fields.
 *
 * Returns a repaired COPY only when the signature is detected AND the tail
 * re-parses; otherwise returns the input unchanged (a pure no-op for
 * well-formed calls). Never throws — a partial/garbled reconstruction still
 * has to pass saveEntryFieldErrors before it is persisted.
 */
export function repairSwallowedEntryArgs<T extends Record<string, unknown>>(entry: T): T {
  // Only engage when required fields are absent — a well-formed call, and any
  // update that legitimately omits macros, is left untouched.
  if (entry.meal !== undefined && entry.calories !== undefined) return entry
  const desc = typeof entry.description === 'string' ? entry.description : ''
  if (!desc) return entry
  const m = desc.match(
    /^([\s\S]*?)",\s*"(?:meal|calories|protein_g|carbs_g|fat_g|ai_confidence|datetime|citations)"\s*:/,
  )
  if (!m) return entry
  const realDesc = m[1]
  const tail = desc.slice(realDesc.length + 3) // skip the `", ` field boundary
  try {
    const tailObj = JSON.parse(`{${tail}}`) as Record<string, unknown>
    return { ...entry, description: realDesc, ...tailObj } as T
  } catch {
    // Tail wasn't cleanly reconstructable (e.g. itself truncated) — leave the
    // entry as-is; the field validator will reject it and the model retries.
    return entry
  }
}

/**
 * Layer 2 — validation. Returns the list of missing/invalid REQUIRED fields
 * for a save_food_entry entry (empty = valid). A structurally-valid but
 * semantically-incomplete tool call (see above) must be rejected, never
 * persisted as a null-macro row. `calories`/macros of 0 are valid — that is
 * intentional skipped-meal logging (BASE_SYSTEM).
 */
export function saveEntryFieldErrors(entry: Record<string, unknown>): string[] {
  const errs: string[] = []
  if (typeof entry.meal !== 'string' || !MEAL_SET.has(entry.meal)) errs.push('meal')
  for (const f of ['calories', 'protein_g', 'carbs_g', 'fat_g'] as const) {
    const v = entry[f]
    if (typeof v !== 'number' || !Number.isFinite(v)) errs.push(f)
  }
  return errs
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
  /**
   * The last N user messages in chronological order with the most
   * recent FIRST (devnote #97 widened from a single message — see
   * comment on validateSaveAgainstRecent). Used by the save/update
   * guardrail to token-match proposed tool-call entries against a
   * small window of recent user words rather than only the very last
   * message. That fixes the #97 over-strict case where an obvious
   * conversational reply ("look them up", "chocolate covered") had
   * no token overlap with the item being discussed and the AI got
   * stuck retrying rejected updates.
   */
  recentUserMessages?: Array<{
    text: string
    hasImages: boolean
  }>
}

// ─── HARD GUARDRAIL VALIDATOR (devnote #88 → relaxed in #97 → #130) ───
//
// Three prompt-rule iterations (#76, #84, #85) failed to stop the model
// from bundling prior-turn items into save_food_entries. This validator
// runs BEFORE any NocoDB write and rejects calls whose proposed entries
// don't have meaningful token overlap with the user's recent words.
//
// Relaxation history:
//   #97 — token-match against ≥50% of candidate tokens, over a window
//         of the last 3 (CREATE) / 5 (UPDATE) user messages. Replaced
//         a stricter "single-message, 50%" rule that blocked legit
//         conversational updates ("look them up", "chocolate covered").
//   #130 — dropped the ≥50% ratio to "any single title-token match"
//         (still over the same window). The 50% denominator was
//         inflated by brand prefixes — "Favorite Day Glazed Apple
//         Fritter" failed against a user who said "fritter" because
//         the four brand/modifier tokens dragged the ratio under
//         threshold. The bundling protection only cares whether the
//         title has SOME semantic overlap with what the user recently
//         said; a single content-token match (already filtered for
//         stopwords + len >2 by tokenize()) is sufficient evidence
//         the call isn't a prior-turn bundle. ZERO overlap still
//         rejects — that's the actual attack signature.
//
// Rules:
//   - Catch-all phrases on the latest user message → skip validation.
//   - Image-only message + short text → cap at 2 entries.
//   - Otherwise → tokenize the candidate (new title for CREATE,
//     existing-row title for UPDATE). If any title token appears in
//     the recent-user-message union, accept. If the title is empty,
//     fall back to ≥50% overlap on the description (rare path).
//   - Singular tool: any failure → reject.
//   - Bulk tool: MORE THAN 1 failure → reject batch.

const CATCH_ALL_RE =
  /\b(log|save|delete|update|move|fix|change|edit|correct)\s+(all|every|those|them|these|it)\b|\b(log|save|do|fix)\s+it\b|\bdo\s+that\b|\bgo\s+ahead\b|\bproceed\b|\b(look|check|search)\s+(it|them|those|these)\s+up\b|\b(look|check|search)\s+(up|that\s+up)\b|\b(yes|yeah|yup|sure|okay?|correct|right|sounds\s+good)\b/i

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'in', 'on', 'at', 'to', 'for', 'with',
  'is', 'was', 'are', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do',
  'does', 'did', 'will', 'would', 'should', 'could', 'may', 'might', 'must', 'shall',
  'my', 'your', 'his', 'her', 'its', 'our', 'their', 'me', 'you', 'him', 'them',
  'this', 'that', 'these', 'those', 'i', 'we', 'they', 'it', 'just', 'also', 'too',
  'from', 'as', 'by', 'so', 'if', 'about', 'into', 'over', 'than', 'then', 'now',
  'snack', 'lunch', 'dinner', 'breakfast', 'drink', 'meal', // meal-type words are noise
  'log', 'logged', 'save', 'saved', 'add', 'added', 'had', 'have', // logging verbs
])

function tokenize(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP_WORDS.has(w)),
  )
}

function titleMatchesText(
  title: string,
  description: string,
  userTokens: Set<string>,
): boolean {
  // #130 — was: require ≥50% of candidate tokens to overlap with the
  // user-window union. That denominator was inflated by brand prefixes
  // and modifiers ("Favorite Day Glazed Apple Fritter" has 5 tokens;
  // only "fritter" carries the food identity, giving 20% overlap with
  // a user who said "fritter" — silently rejected). The whole-message
  // bundling protection only cares whether the title has ANY semantic
  // overlap with what the user recently said; a single matching content
  // token is sufficient evidence that the title isn't bundled in from
  // an unrelated prior turn. Tokenize already filters stopwords and
  // tokens of length ≤2, so a single hit is a real food-word match,
  // not a "the"/"and" coincidence.
  //
  // Reject mode remains: title-tokens present but ZERO overlap with the
  // user window. That's the actual bundling signature.
  const titleTokens = tokenize(title)
  if (titleTokens.size > 0) {
    for (const t of titleTokens) {
      if (userTokens.has(t)) return true
    }
    return false
  }
  // Description fallback: the AI omitted a title (rare). Use the
  // original 50% rule on description tokens so we don't open a hole
  // when the candidate name lives in a freeform description.
  const descTokens = tokenize(description)
  if (descTokens.size === 0) return false
  let hits = 0
  for (const t of descTokens) {
    if (userTokens.has(t)) hits++
  }
  return hits / descTokens.size >= 0.5
}

interface ValidationResult {
  ok: boolean
  rejection?: string
}

interface CandidateEntry {
  /** What we token-match for THIS entry — the new title for CREATEs, existing-row title for UPDATEs. */
  candidateTitle: string
  candidateDesc: string
  /** Label used in rejection messages so the AI knows which item failed. */
  label: string
}

/**
 * Build the union of token sets across the recent-message window
 * AND a per-message ordered list (so we can downweight older
 * messages if needed in the future).
 */
function tokensFromRecent(recent: Array<{ text: string }>): Set<string> {
  const union = new Set<string>()
  for (const m of recent) {
    for (const t of tokenize(m.text)) union.add(t)
  }
  return union
}

/**
 * Core validator (devnote #97). Caller supplies the candidate
 * entries — for CREATEs they're built straight from args, for
 * UPDATEs they're built from the EXISTING NocoDB row's title +
 * description (fetched in executeTool before this runs).
 */
export function validateSaveAgainstRecent(
  toolName: string,
  isBulk: boolean,
  candidates: CandidateEntry[],
  recent: Array<{ text: string; hasImages: boolean }>,
  windowSize: number,
): ValidationResult {
  // No conversation context at all — never block (defensive).
  if (recent.length === 0) return { ok: true }

  const latest = recent[0]
  const userText = (latest.text ?? '').trim()
  const hasImages = latest.hasImages

  // Catch-all phrases on the latest user message → skip validation
  // entirely. User authorized acting on prior-turn discussion.
  if (userText && CATCH_ALL_RE.test(userText)) return { ok: true }

  // Image-only with little text → cap at 2 entries; can't token-match
  // a photo.
  if (hasImages && userText.length < 30) {
    if (candidates.length > 2) {
      return {
        ok: false,
        rejection: `REJECTED (server guardrail #88/#97): image-only message can log at most 2 items, got ${candidates.length}. The model may be bundling prior-turn items. Ask the user to clarify which items they want logged from the photo.`,
      }
    }
    return { ok: true }
  }

  const window = recent.slice(0, windowSize)
  const unionTokens = tokensFromRecent(window)

  if (unionTokens.size === 0 && !hasImages) {
    return {
      ok: false,
      rejection: `REJECTED (server guardrail #88/#97): the last ${window.length} user message(s) contain no food-item text and no images. Ask the user what to log.`,
    }
  }

  const failed: string[] = []
  for (const c of candidates) {
    if (!titleMatchesText(c.candidateTitle, c.candidateDesc, unionTokens)) {
      failed.push(c.label)
    }
  }
  if (failed.length === 0) return { ok: true }

  const windowDescription =
    window.length === 1
      ? "user's most recent message"
      : `last ${window.length} user messages`

  // Singular tool: any failure → reject.
  if (!isBulk) {
    return {
      ok: false,
      rejection: `REJECTED (server guardrail #88/#97): "${failed[0]}" was not mentioned in the ${windowDescription} ("${userText.slice(0, 100)}..."). Only act on items the user explicitly named in their recent messages. If the user wants you to act on something from earlier discussion, they must say "log all of those" / "look them up" / "fix it" or similar.`,
    }
  }

  // Bulk tool: MORE than 1 failure → reject entire batch.
  if (failed.length > 1) {
    return {
      ok: false,
      rejection: `REJECTED (server guardrail #88/#97): ${failed.length} of ${candidates.length} items not mentioned in the ${windowDescription}: ${failed.map((t) => `"${t}"`).join(', ')}. This looks like prior-turn bundling. Retry with only the items the user named recently, or ask the user explicitly.`,
    }
  }

  // Exactly 1 failure in a bulk call — within tolerance. Allow but log.
  console.warn(
    `[guardrail #88/#97] bulk ${toolName} allowed with 1 unmatched item "${failed[0]}" — within tolerance.`,
  )
  return { ok: true }
}

/**
 * @deprecated kept as a thin shim for old callers / tests.
 * Use validateSaveAgainstRecent which supports the recent-message
 * window and externally-supplied candidate entries.
 */
export function validateSaveAgainstUserMessage(
  toolName: string,
  args: Record<string, unknown>,
  current: { text: string; hasImages: boolean } | undefined,
): ValidationResult {
  if (!current) return { ok: true }
  const isBulk = toolName === 'save_food_entries' || toolName === 'update_food_entries'
  const entries: Record<string, unknown>[] = isBulk
    ? Array.isArray(args.entries)
      ? (args.entries as Record<string, unknown>[])
      : []
    : [args]
  const candidates: CandidateEntry[] = entries.map((e) => {
    const title = typeof e.title === 'string' ? e.title : ''
    const desc = typeof e.description === 'string' ? e.description : ''
    return { candidateTitle: title, candidateDesc: desc, label: title || desc.slice(0, 40) || '(unnamed)' }
  })
  return validateSaveAgainstRecent(toolName, isBulk, candidates, [current], 1)
}
// ───────────────────────────────────────────────────────────────────────

/**
 * Build a structured failure result the AI can follow per the
 * BASE_SYSTEM tool-error policy (devnote #102). The `error` string
 * remains backwards-compatible for any consumer that didn't
 * upgrade; `error_type` + `user_facing_hint` are the new contract.
 */
function failure(
  type: ToolErrorType,
  error: string,
  user_facing_hint: string,
): ToolResult {
  return { ok: false, error_type: type, error, user_facing_hint }
}

/**
 * Map a thrown error from the NocoDB layer (or anywhere in
 * executeTool) into the structured error contract (#102). The AI's
 * loop sees this and follows the policy without retrying tools
 * that won't succeed.
 */
export function classifyThrown(err: unknown): ToolResult {
  const msg = err instanceof Error ? err.message : String(err)
  if (/\b429\b|throttler|too many requests/i.test(msg)) {
    return failure(
      'throttled',
      msg,
      "I hit a temporary database rate limit and the write wasn't saved. Your message is safe — try again in a moment.",
    )
  }
  if (/circuit/i.test(msg)) {
    return failure(
      'circuit_open',
      msg,
      "Database is temporarily unavailable (rate-limit cooldown). The Retry button at the top should clear it, or wait a few minutes.",
    )
  }
  if (/\b404\b|not found/i.test(msg)) {
    return failure(
      'not_found',
      msg,
      "I couldn't find that entry — did you mean a different one?",
    )
  }
  if (/\b400\b|invalid|bad request/i.test(msg)) {
    return failure(
      'invalid_args',
      msg,
      "Something about the request didn't validate. Could you clarify what you wanted?",
    )
  }
  if (/network|fetch|abort|timeout|timed out/i.test(msg)) {
    return failure(
      'network',
      msg,
      'Network issue talking to the database — please try again.',
    )
  }
  return failure('unknown', msg, 'Something went wrong on my end — please try again.')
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
    return failure(
      'invalid_args',
      `bad arguments JSON: ${(e as Error).message}`,
      "Sorry — I sent a malformed tool call. Could you clarify what you wanted?",
    )
  }

  const tableId = tableIds.foodEntries()

  // Hard guardrail (devnotes #88 → #97). Two modes:
  //   - CREATEs (save_food_entry / save_food_entries) — token-match
  //     the NEW title from args against the last 3 user messages.
  //   - UPDATEs (update_food_entry / update_food_entries) — fetch
  //     the EXISTING NocoDB row's title first, token-match it
  //     against the last 5 user messages. This is what handles the
  //     Tru Fru case: the AI is correcting an entry that the user
  //     logged earlier and is now referring to obliquely ("look
  //     them up"). The existing title has tokens that match what
  //     was said when the entry was logged a few turns back.
  // Both modes are bypassed by CATCH_ALL_RE on the latest message
  // and by image-only short-text messages (cap at 2 entries).
  const recent = ctx.recentUserMessages ?? []
  if (name === 'save_food_entry' || name === 'save_food_entries') {
    const isBulk = name === 'save_food_entries'
    const entries: Record<string, unknown>[] = isBulk
      ? Array.isArray(args.entries)
        ? (args.entries as Record<string, unknown>[])
        : []
      : [args]
    const candidates: CandidateEntry[] = entries.map((e) => {
      const title = typeof e.title === 'string' ? e.title : ''
      const desc = typeof e.description === 'string' ? e.description : ''
      return { candidateTitle: title, candidateDesc: desc, label: title || desc.slice(0, 40) || '(unnamed)' }
    })
    const v = validateSaveAgainstRecent(name, isBulk, candidates, recent, 3)
    if (!v.ok) {
      console.warn(`[guardrail #88/#97] ${name} REJECTED — ${v.rejection}`)
      return failure(
        'guardrail_rejected',
        v.rejection ?? 'rejected by server guardrail',
        v.rejection ?? "I couldn't make that change — the server's safety check blocked it. Want to be more specific about which item?",
      )
    }
  } else if (name === 'update_food_entry' || name === 'update_food_entries') {
    const isBulk = name === 'update_food_entries'
    const rawEntries: Record<string, unknown>[] = isBulk
      ? Array.isArray(args.entries)
        ? (args.entries as Record<string, unknown>[])
        : []
      : [args]

    // Fetch each existing row so we can token-match the row that
    // ALREADY EXISTS (which carries the original food-name tokens
    // from when the user first logged it). Missing rows fall back
    // to the AI-proposed title for the match — better than failing
    // hard on a transient NocoDB blip.
    const candidates: CandidateEntry[] = []
    for (const e of rawEntries) {
      const id = Number(e.entry_id)
      let existingTitle = ''
      let existingDesc = ''
      if (Number.isFinite(id)) {
        try {
          const before = await listRecords<Record<string, unknown>>(tableId, {
            where: `(Id,eq,${id})`,
            limit: 1,
          }, ctx.auth)
          const row = before.list[0]
          if (row) {
            if (typeof row.Title === 'string') existingTitle = row.Title
            if (typeof row.Description === 'string') existingDesc = row.Description
          }
        } catch (err) {
          console.warn(`[guardrail #88/#97] could not fetch existing row #${id} for validation:`, err)
        }
      }
      const proposedTitle = typeof e.title === 'string' ? e.title : ''
      const proposedDesc = typeof e.description === 'string' ? e.description : ''
      candidates.push({
        candidateTitle: existingTitle || proposedTitle,
        candidateDesc: existingDesc || proposedDesc,
        label: existingTitle || proposedTitle || `entry #${id}`,
      })
    }
    const v = validateSaveAgainstRecent(name, isBulk, candidates, recent, 5)
    if (!v.ok) {
      console.warn(`[guardrail #88/#97] ${name} REJECTED — ${v.rejection}`)
      return failure(
        'guardrail_rejected',
        v.rejection ?? 'rejected by server guardrail',
        v.rejection ?? "I couldn't make that change — the server's safety check blocked it. Want to be more specific about which item?",
      )
    }
  }

  try {
    if (name === 'save_food_entry') {
      // Meal-JSON regression guard (2026-07-17): salvage the escaped-
      // description-quote corruption, then reject if required fields are
      // still missing rather than writing a null-macro row.
      const entry = repairSwallowedEntryArgs(args)
      const errs = saveEntryFieldErrors(entry)
      if (errs.length) {
        return failure(
          'invalid_args',
          `save_food_entry rejected: malformed tool arguments — required field(s) missing/invalid after parse: ${errs.join(', ')}. Likely the escaped-description-quote bug (description's closing quote written as \\" instead of ", swallowing the trailing fields) that could not be auto-repaired.`,
          "One moment — re-logging that with full nutrition. Re-issue the save_food_entry call now with meal, calories, protein_g, carbs_g and fat_g as separate top-level fields and a properly-closed description string. Do NOT ask the user to resend.",
        )
      }
      // Always provide a DateTime — the AI is asked to pass one but doesn't
      // always; without it the entry is invisible to date-filtered Diary views.
      const fields = normalizeArgs(entry, ctx.clientNow, /* defaultDateTime */ true)
      // Carry forward any food photo the user just shared. Mirrors the
      // log_devnote pattern: the chat persistence layer already uploaded
      // the image to NocoDB storage, so we reuse the metadata directly
      // rather than re-uploading.
      if (entry.attach_recent_images === true && ctx.recentUserAttachments?.length) {
        fields.Photos = ctx.recentUserAttachments
      }
      const created = (await createRecord(tableId, fields, ctx.auth)) as { Id: number }
      const fetched = await listRecords<Record<string, unknown>>(tableId, {
        where: `(Id,eq,${created.Id})`,
        limit: 1,
      }, ctx.auth)
      return { ok: true, action: 'logged', entry: fetched.list[0] ?? { Id: created.Id, ...fields } }
    }

    if (name === 'save_food_entries') {
      // Bulk variant of save_food_entry (devnote #77). Writes each
      // entry sequentially with a small pacing delay between calls —
      // NocoDB Cloud's free-tier throttler permits roughly 1-2
      // writes/second per IP, so consecutive POSTs in the same
      // tool-rounds turn were 429-ing intermittently. The pacing here
      // plus the bumped nocoFetch retry budget (#77) keeps a 4-5
      // item batch reliable.
      const rawEntries = Array.isArray(args.entries) ? args.entries : []
      if (rawEntries.length === 0) {
        return failure(
          'invalid_args',
          'entries array required',
          "I tried to send a bulk request but didn't include the entries — could you re-state what you wanted?",
        )
      }
      const attachImages = args.attach_recent_images === true
      const carried = attachImages && ctx.recentUserAttachments?.length
        ? ctx.recentUserAttachments
        : null
      const entriesOut: Record<string, unknown>[] = []
      const failedIndices: number[] = []
      const PACING_MS = 350
      for (let i = 0; i < rawEntries.length; i++) {
        // Meal-JSON regression guard (2026-07-17): salvage + validate each
        // entry; a still-invalid one is failed (never written null-macro)
        // rather than silently persisted.
        const e = repairSwallowedEntryArgs(rawEntries[i] as Record<string, unknown>)
        const errs = saveEntryFieldErrors(e)
        if (errs.length) {
          failedIndices.push(i + 1)
          console.warn(
            `save_food_entries: entry ${i + 1}/${rawEntries.length} rejected — malformed tool JSON, missing/invalid ${errs.join(', ')}`,
          )
          if (i < rawEntries.length - 1) await new Promise((r) => setTimeout(r, PACING_MS))
          continue
        }
        try {
          const fields = normalizeArgs(e, ctx.clientNow, /* defaultDateTime */ true)
          if (carried) fields.Photos = carried
          const created = (await createRecord(tableId, fields, ctx.auth)) as { Id: number }
          const fetched = await listRecords<Record<string, unknown>>(tableId, {
            where: `(Id,eq,${created.Id})`,
            limit: 1,
          }, ctx.auth)
          entriesOut.push(fetched.list[0] ?? { Id: created.Id, ...fields })
        } catch (err) {
          failedIndices.push(i + 1)
          console.warn(
            `save_food_entries: entry ${i + 1}/${rawEntries.length} failed:`,
            err instanceof Error ? err.message : err,
          )
        }
        // Pace between writes so the rate limiter has breathing room.
        // Skip the trailing pause — nothing to wait for after the last
        // write.
        if (i < rawEntries.length - 1) {
          await new Promise((r) => setTimeout(r, PACING_MS))
        }
      }
      return {
        ok: failedIndices.length === 0,
        action: 'logged_many',
        entries: entriesOut,
        logged_count: entriesOut.length,
        ...(failedIndices.length ? { failed_indices: failedIndices } : {}),
        ...(failedIndices.length
          ? {
              error: `${failedIndices.length} of ${rawEntries.length} entries failed to save (positions: ${failedIndices.join(', ')})`,
            }
          : {}),
      }
    }

    if (name === 'update_food_entry') {
      const id = Number(args.entry_id)
      if (!Number.isFinite(id)) {
        return failure(
          'invalid_args',
          'entry_id required',
          "I tried to update/delete an entry but the id wasn't valid — which entry did you mean?",
        )
      }
      const beforeList = await listRecords<Record<string, unknown>>(tableId, {
        where: `(Id,eq,${id})`,
        limit: 1,
      }, ctx.auth)
      const before = beforeList.list[0]
      const { entry_id: _entryId, ...rest } = args
      void _entryId
      // Pass clientNow so naive timestamps the AI supplies on update get
      // the correct offset. defaultDateTime is false — we never want to
      // silently reset an existing row's timestamp when the AI doesn't
      // include `datetime` in its update args. repairSwallowedEntryArgs
      // recovers macros the model swallowed into `description` (2026-07-17
      // regression) so an edit like "make it 2 scoops" doesn't silently drop
      // the new numbers; it is a no-op on well-formed updates.
      const fields = normalizeArgs(
        repairSwallowedEntryArgs(rest as Record<string, unknown>),
        ctx.clientNow,
      )
      await updateRecord(tableId, id, fields, ctx.auth)
      const afterList = await listRecords<Record<string, unknown>>(tableId, {
        where: `(Id,eq,${id})`,
        limit: 1,
      }, ctx.auth)
      return { ok: true, action: 'updated', before, entry: afterList.list[0] }
    }

    if (name === 'update_food_entries') {
      // Bulk variant of update_food_entry (devnote #80). Same pacing
      // as save_food_entries — sequential writes with a 350ms gap
      // between each so a 5-entry "move all of these to yesterday"
      // batch doesn't trip NocoDB's per-IP throttler.
      const rawEntries = Array.isArray(args.entries) ? args.entries : []
      if (rawEntries.length === 0) {
        return failure(
          'invalid_args',
          'entries array required',
          "I tried to send a bulk request but didn't include the entries — could you re-state what you wanted?",
        )
      }
      const beforeOut: Record<string, unknown>[] = []
      const entriesOut: Record<string, unknown>[] = []
      const failedIndices: number[] = []
      const PACING_MS = 350
      for (let i = 0; i < rawEntries.length; i++) {
        const e = rawEntries[i] as Record<string, unknown>
        const id = Number(e.entry_id)
        if (!Number.isFinite(id)) {
          failedIndices.push(i + 1)
          continue
        }
        try {
          const beforeList = await listRecords<Record<string, unknown>>(tableId, {
            where: `(Id,eq,${id})`,
            limit: 1,
          }, ctx.auth)
          const before = beforeList.list[0]
          const { entry_id: _eid, ...rest } = e
          void _eid
          const fields = normalizeArgs(
            repairSwallowedEntryArgs(rest as Record<string, unknown>),
            ctx.clientNow,
          )
          await updateRecord(tableId, id, fields, ctx.auth)
          const afterList = await listRecords<Record<string, unknown>>(tableId, {
            where: `(Id,eq,${id})`,
            limit: 1,
          }, ctx.auth)
          if (before) beforeOut.push(before)
          entriesOut.push(afterList.list[0] ?? { Id: id, ...fields })
        } catch (err) {
          failedIndices.push(i + 1)
          console.warn(
            `update_food_entries: entry ${i + 1}/${rawEntries.length} (id=${id}) failed:`,
            err instanceof Error ? err.message : err,
          )
        }
        if (i < rawEntries.length - 1) {
          await new Promise((r) => setTimeout(r, PACING_MS))
        }
      }
      return {
        ok: failedIndices.length === 0,
        action: 'updated_many',
        entries: entriesOut,
        before_entries: beforeOut,
        updated_count: entriesOut.length,
        ...(failedIndices.length ? { failed_indices: failedIndices } : {}),
        ...(failedIndices.length
          ? {
              error: `${failedIndices.length} of ${rawEntries.length} entries failed to update (positions: ${failedIndices.join(', ')})`,
            }
          : {}),
      }
    }

    if (name === 'delete_food_entry') {
      const id = Number(args.entry_id)
      if (!Number.isFinite(id)) {
        return failure(
          'invalid_args',
          'entry_id required',
          "I tried to update/delete an entry but the id wasn't valid — which entry did you mean?",
        )
      }
      const beforeList = await listRecords<Record<string, unknown>>(tableId, {
        where: `(Id,eq,${id})`,
        limit: 1,
      }, ctx.auth)
      const before = beforeList.list[0]
      await deleteRecord(tableId, id, ctx.auth)
      return { ok: true, action: 'deleted', before }
    }

    if (name === 'delete_food_entries') {
      const raw = Array.isArray(args.entry_ids) ? args.entry_ids : []
      // Coerce to finite integers, dedupe, drop garbage so a single bad
      // value doesn't poison the whole batch.
      const ids = Array.from(
        new Set(
          raw
            .map((v) => Number(v))
            .filter((n) => Number.isFinite(n) && n > 0),
        ),
      ) as number[]
      if (ids.length === 0) {
        return failure(
          'invalid_args',
          'entry_ids must be a non-empty array of numbers',
          "I tried to bulk-delete but the id list was empty or malformed — which entries did you mean?",
        )
      }
      // Snapshot every row first so the chat card can show what was
      // removed (parallel to delete_food_entry's `before`). One list
      // call covers the lot — Id IN (1,2,3,...) via NocoDB's `in` op.
      // Injection-safe (#146): `ids` is guaranteed non-empty (guard
      // above) and every element is a coerced finite number, so the
      // interpolation can never carry filter metacharacters.
      const where = `(Id,in,${ids.join(',')})`
      const snapshotResp = await listRecords<Record<string, unknown>>(tableId, {
        where,
        limit: Math.max(1, ids.length),
      }, ctx.auth)
      const beforeMap = new Map<number, Record<string, unknown>>()
      for (const row of snapshotResp.list) {
        const rid = Number(row.Id)
        if (Number.isFinite(rid)) beforeMap.set(rid, row)
      }
      const before_many: Record<string, unknown>[] = []
      const failed_ids: number[] = []
      // Sequential to play nicely with the rate limiter — devnote #64.
      // Bulk DELETE isn't supported by NocoDB v2 across arbitrary rows
      // anyway, so we issue one DELETE per id.
      for (const id of ids) {
        try {
          await deleteRecord(tableId, id, ctx.auth)
          const row = beforeMap.get(id)
          if (row) before_many.push(row)
        } catch (err) {
          failed_ids.push(id)
          console.warn(
            `delete_food_entries: id=${id} failed:`,
            err instanceof Error ? err.message : err,
          )
        }
      }
      return {
        ok: failed_ids.length === 0,
        action: 'deleted_many',
        before_many,
        deleted_count: before_many.length,
        ...(failed_ids.length ? { failed_ids } : {}),
        ...(failed_ids.length
          ? {
              error: `${failed_ids.length} of ${ids.length} deletes failed (ids: ${failed_ids.join(', ')})`,
            }
          : {}),
      }
    }

    if (name === 'list_entries') {
      const from = String(args.from ?? '')
      const to = String(args.to ?? '')
      // #133 — was: ±1-day UTC widening + exactDate filter, with a JS
      // post-filter that mapped each row back to its local date and
      // dropped the over-fetched neighbours. Replaced with a precise
      // local-day-to-UTC-instant query via the #131b helper so the
      // server returns exactly the local range the AI asked for. The
      // post-filter below stays as defense-in-depth (e.g., DST edge
      // cases where the client's offset disagrees with ours).
      const offsetMinutes = parseClientNow(ctx.clientNow)?.offsetMinutes ?? 0
      let where: string | undefined
      if (from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
        const range = localDayToUtcRange(from, to, offsetMinutes)
        where = `(DateTime,ge,${range.gte})~and(DateTime,le,${range.lte})`
      } else if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) {
        // Open-ended upper bound — pin lower to start-of-local-day.
        const range = localDayToUtcRange(from, from, offsetMinutes)
        where = `(DateTime,ge,${range.gte})`
      } else if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
        const range = localDayToUtcRange(to, to, offsetMinutes)
        where = `(DateTime,le,${range.lte})`
      }
      // Paginate (devnote #90) — a wide date range can easily blow
      // past NocoDBs single-page 100-row cap; the previous limit:200
      // was actually 100 in practice and the AI was getting a
      // truncated view of the users history.
      const result = await listAllRecords<Record<string, unknown>>(tableId, {
        where: where || undefined,
        sort: '-DateTime',
      }, ctx.auth)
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
      // Hand the model the LOCAL day/clock alongside the raw UTC DateTime so
      // it never has to do timezone math to answer "which day was this on".
      // DateTime is real UTC, so a 20:00 local dinner reads as "…T00:00Z" —
      // the next calendar date. Left to convert on its own the model regularly
      // attributes late entries to the wrong day.
      const entries = filtered.map((e) => {
        const dt = typeof e.DateTime === 'string' ? e.DateTime : ''
        if (!dt) return e
        return {
          ...e,
          local_date: entryLocalDate(dt, offsetMinutes),
          local_time: entryLocalTime(dt, offsetMinutes),
        }
      })
      return { ok: true, action: 'listed', entries }
    }

    if (name === 'log_devnote') {
      const devNoteTable = tableIds.devNotes()
      const fields: Record<string, unknown> = {
        // #122 — strip literal `\n` / `\t` escape sequences from
        // markdown fields before persistence.
        Title: denormalizeEscapes(String(args.title ?? '')).slice(0, 200) || 'Untitled',
        Description: denormalizeEscapes(String(args.description ?? '')),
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
      const created = (await createRecord(devNoteTable, fields, ctx.auth)) as Record<string, unknown>
      return { ok: true, action: 'devnote', devnote: { ...fields, Id: created.Id } }
    }

    // ───── Saved-Meal tool branches (devnote #55) ────────────────────
    if (name === 'list_saved_meals') {
      const mealsTable = tableIds.meals()
      // escapeLikeValue (#146) — AI-supplied query text is interpolated
      // into the NocoDB-grammar filter; unescaped ( ) , ~ would inject
      // extra where clauses.
      const q = typeof args.query === 'string' ? escapeLikeValue(args.query.trim()) : ''
      const sort = args.sort === 'usage' ? '-UsageCount,-CreatedAt' : '-CreatedAt'
      const where = q
        ? `(Title,like,%${q}%)~or(Description,like,%${q}%)~or(Tags,like,%${q}%)`
        : undefined
      const result = await listRecords<Record<string, unknown>>(mealsTable, {
        where,
        sort,
        limit: 50,
      }, ctx.auth)
      return { ok: true, action: 'meals_listed', meals: result.list }
    }

    if (name === 'save_meal') {
      const mealsTable = tableIds.meals()
      // Optional inheritance from a source FoodEntry. Lets the AI honour
      // "save my last lunch as a meal" without re-deriving the macros it
      // already knows.
      let seed: Record<string, unknown> = {}
      const sourceId = Number(args.source_entry_id)
      if (Number.isFinite(sourceId)) {
        const seedRow = await listRecords<Record<string, unknown>>(tableIds.foodEntries(), {
          where: `(Id,eq,${sourceId})`,
          limit: 1,
        }, ctx.auth)
        const r = seedRow.list[0]
        if (r) {
          seed = {
            Title: r.Title,
            Description: r.Description,
            Calories: r.Calories,
            Protein: r.Protein_g,
            Carbs: r.Carbs_g,
            Fat: r.Fat_g,
            // Photos: we deliberately do NOT clone — saving a meal doesn't
            // imply re-using the entry's photo. AI can supply photos via
            // the Meals UI separately.
          }
        }
      }
      const fields: Record<string, unknown> = {
        // #122 — strip literal `\n` from markdown fields. Seed value
        // (when cloning from a FoodEntry) is already normalised on
        // its own write path, but we re-normalise defensively in
        // case the seed predates the fix.
        Title: denormalizeEscapes(pickString(args.title, seed.Title) || 'Untitled'),
        Description: denormalizeEscapes(pickString(args.description, seed.Description) ?? ''),
        Calories: pickNumber(args.kcal, seed.Calories) ?? 0,
        Protein: pickNumber(args.p, seed.Protein) ?? 0,
        Carbs: pickNumber(args.c, seed.Carbs) ?? 0,
        Fat: pickNumber(args.f, seed.Fat) ?? 0,
        Tags: typeof args.tags === 'string' ? args.tags : '',
        UsageCount: 0,
      }
      const created = (await createRecord(mealsTable, fields, ctx.auth)) as Record<string, unknown>
      return { ok: true, action: 'meal_saved', meal: { ...fields, Id: created.Id } }
    }

    if (name === 'log_saved_meal') {
      const mealId = Number(args.meal_id)
      if (!Number.isFinite(mealId)) {
        return failure(
          'invalid_args',
          'meal_id required',
          "I tried to log a saved meal but the meal id wasn't valid — which saved meal did you mean?",
        )
      }
      const mealsTable = tableIds.meals()
      const mealRow = await listRecords<Record<string, unknown>>(mealsTable, {
        where: `(Id,eq,${mealId})`,
        limit: 1,
      }, ctx.auth)
      const meal = mealRow.list[0]
      if (!meal) {
        return failure(
          'not_found',
          `meal ${mealId} not found`,
          "I couldn't find that saved meal — has it been deleted? Want me to look up your current saved meals?",
        )
      }

      const modifier = typeof args.modifier === 'string' ? args.modifier.trim() : ''
      // Override-or-fallback. When the AI passes a modifier it MUST also
      // pass the adjusted overrides (per the tool description); the AI is
      // the one doing the math now (devnote #55 spec change). When the
      // modifier is absent, every override is absent too and we fall back
      // to the saved-meal's values verbatim — pure as-is copy.
      // #122 — strip literal `\n` from markdown fields.
      const title = denormalizeEscapes(pickString(args.title, meal.Title) ?? 'Untitled')
      let description = denormalizeEscapes(pickString(args.description, meal.Description) ?? '')
      const kcal = pickNumber(args.calories, meal.Calories) ?? 0
      const p = pickNumber(args.protein_g, meal.Protein) ?? 0
      const c = pickNumber(args.carbs_g, meal.Carbs) ?? 0
      const f = pickNumber(args.fat_g, meal.Fat) ?? 0
      const confidence: 'low' | 'medium' | 'high' =
        args.ai_confidence === 'low' || args.ai_confidence === 'high'
          ? args.ai_confidence
          : 'medium'

      // Defensive: if the AI passed a modifier but did NOT supply a
      // description override (it should), append the modifier text as a
      // breadcrumb so the change is visible somewhere in the row.
      if (modifier && !pickString(args.description)) {
        description = `${description.trimEnd()}\n\n*Modifier:* ${modifier}`.trim()
      }

      // Build the FoodEntry insert. Reuse normalizeDateTime so a naive
      // `at_time` from the AI gets the user's offset applied (devnote
      // #41 / #42).
      const inferMeal = (dt: string): string => {
        const d = parseClientNow(dt)
        const h = d ? Number(d.localTime.split(':')[0]) : new Date().getUTCHours()
        if (h >= 4 && h < 10) return 'Breakfast'
        if (h >= 10 && h < 14) return 'Lunch'
        if (h >= 17 && h < 21) return 'Dinner'
        return 'Snack'
      }
      const fields: Record<string, unknown> = {
        Title: title,
        Description: description,
        Calories: kcal,
        Protein_g: p,
        Carbs_g: c,
        Fat_g: f,
        AI_Confidence: confidence,
        Meal: typeof args.meal_type === 'string' && (MEAL_VALUES as readonly string[]).includes(args.meal_type)
          ? args.meal_type
          : inferMeal(typeof args.at_time === 'string' ? args.at_time : (ctx.clientNow ?? '')),
        DateTime: normalizeDateTime(args.at_time, ctx.clientNow),
      }
      // Photos: forward the meal's saved photos onto the new entry so the
      // logged row visually matches the saved-meal card. Cheap reuse of
      // the existing NocoAttachmentMeta — the files already live in
      // NocoDB storage.
      const mealPhotos = parseAttachmentList(meal.Photos)
      if (mealPhotos.length) fields.Photos = mealPhotos

      const entryTable = tableIds.foodEntries()
      const created = (await createRecord(entryTable, fields, ctx.auth)) as { Id: number }
      const entryFetched = await listRecords<Record<string, unknown>>(entryTable, {
        where: `(Id,eq,${created.Id})`,
        limit: 1,
      }, ctx.auth)

      // Bump UsageCount so most-logged sort surfaces favourite meals.
      // Best-effort — failure here doesn't block the entry insert.
      try {
        await updateRecord(mealsTable, mealId, {
          UsageCount: Number(meal.UsageCount ?? 0) + 1,
        }, ctx.auth)
      } catch {
        // ignore
      }

      return {
        ok: true,
        action: 'meal_logged',
        entry: entryFetched.list[0] ?? { Id: created.Id, ...fields },
        meal,
        ...(modifier ? { note: `modifier: ${modifier}` } : {}),
      }
    }

    if (name === 'web_search') {
      // #116 — Tavily-backed web search. Gated on TAVILY_API_KEY
      // presence so the tool is dormant until Joe configures it
      // in Vercel env vars. Returns a not_found-shaped failure
      // when unconfigured so the AI's #102 policy tells the user
      // gracefully ("search isn't set up — best estimate from
      // training").
      if (!isWebSearchConfigured()) {
        return failure(
          'not_found',
          'TAVILY_API_KEY not configured on the server.',
          "Web search isn't set up yet. I'll estimate from training data and tell you the confidence is low.",
        )
      }
      const query = typeof args.query === 'string' ? args.query.trim() : ''
      if (!query) {
        return failure(
          'invalid_args',
          'web_search: query required',
          "I tried to search the web but didn't give the right query — could you re-state what you wanted me to look up?",
        )
      }
      const maxResults = typeof args.max_results === 'number' ? args.max_results : undefined
      const result = await tavilySearch(query, { maxResults })
      return {
        ok: true,
        action: 'web_search',
        web_search: result,
      }
    }

    return failure(
      'unknown',
      `unknown tool: ${name}`,
      'Something went wrong on my end — I tried to use a tool that does not exist. Please try again.',
    )
  } catch (err) {
    // Catch-all classification (#102). Routes NocoDB 429s,
    // CircuitOpenError-shaped errors, network failures, 404s, etc.
    // into the structured error contract the AI follows in
    // BASE_SYSTEM.
    return classifyThrown(err)
  }
}

// ───── helpers used by the saved-meal branches above (devnote #55) ────

function pickString(...candidates: unknown[]): string | undefined {
  for (const v of candidates) {
    if (typeof v === 'string' && v.trim()) return v
  }
  return undefined
}

function pickNumber(...candidates: unknown[]): number | undefined {
  for (const v of candidates) {
    const n = typeof v === 'number' ? v : Number(v)
    if (Number.isFinite(n)) return n
  }
  return undefined
}

function parseAttachmentList(raw: unknown): NocoAttachmentMeta[] {
  if (!raw) return []
  if (Array.isArray(raw)) return raw as NocoAttachmentMeta[]
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? (parsed as NocoAttachmentMeta[]) : []
    } catch {
      return []
    }
  }
  return []
}

/**
 * Compact per-line summary for injecting saved-meal context into the
 * system prompt (paired with formatEntryLine for FoodEntries).
 */
export function formatMealLine(m: Record<string, unknown>): string {
  const id = m.Id
  const title = String(m.Title ?? '').trim()
  const cals = m.Calories ?? 0
  const usage = m.UsageCount ?? 0
  const tags = String(m.Tags ?? '').trim()
  const tagPart = tags ? ` [${tags}]` : ''
  return `meal_id=${id} | ${title} | ${Math.round(Number(cals))} kcal · used ${usage}×${tagPart}`
}

/**
 * Compact per-line summary for injecting today's entries into the system
 * prompt.
 *
 * `offsetMinutes` is the user's signed UTC offset (from clientNow). It is
 * REQUIRED for a correct clock: DateTime is stored as real UTC, so the old
 * `toISOString().slice(11,16)` printed the UTC wall clock — Joe's 08:00 EDT
 * breakfast rendered as "12:00" and his 20:00 dinner as "00:00" (the NEXT
 * day's clock, on a block captioned "Today's entries"). Every downstream
 * judgement the model makes off these times was wrong: meal-of-day reasoning,
 * "is this a duplicate of the 12:00 one", and especially the CLEANUP rule that
 * flags entries timestamped after the current local time as AI-invented —
 * which every evening entry appeared to be. Defaults to 0 (UTC) only so an
 * un-migrated caller still compiles; always pass the real offset.
 */
export function formatEntryLine(e: Record<string, unknown>, offsetMinutes = 0): string {
  const id = e.Id
  const dt = String(e.DateTime ?? '')
  const meal = e.Meal ?? '—'
  const title = String(e.Title ?? '').trim()
  const desc = String(e.Description ?? '').trim()
  const label = title || desc
  const cals = e.Calories ?? 0
  const time = (dt && entryLocalTime(dt, offsetMinutes)) || '--:--'
  return `entry_id=${id} | ${time} ${meal} | ${label} | ${Math.round(Number(cals))} kcal`
}
