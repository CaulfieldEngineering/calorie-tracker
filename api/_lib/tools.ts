import {
  createRecord,
  deleteRecord,
  listAllRecords,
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
        'Log a new food/drink entry. Call this once you have enough info to estimate calories with at least medium confidence. For low confidence, ask one clarifying question instead of calling this. ALWAYS include at least one citation backing the estimate. SERVER GUARDRAIL (devnote #88): the server REJECTS this call if the title does not have meaningful token overlap with the user\'s MOST RECENT message text. Only log items the user explicitly named in their current message. Items from earlier turns are NOT allowed unless the user said "log all those" or similar.',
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
      name: 'save_food_entries',
      description:
        'Log MULTIPLE food/drink entries in a single tool call. ONLY use when the user\'s MOST RECENT message names 2+ items co-mentioned in that one message (e.g., "I had a burger and fries"). NEVER use to bundle items from earlier conversation turns — that is the failure mode that produced phantom entries (devnotes #84/#88). SERVER GUARDRAIL: if MORE than 1 of the proposed entries doesn\'t have token overlap with the user\'s current message text, the WHOLE batch is REJECTED. Server writes the (valid) entries serially with a short delay between each so a batch of 4-5 lands cleanly. Each item in `entries` follows the same shape as save_food_entry\'s parameters.',
      parameters: {
        type: 'object',
        properties: {
          entries: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'Same as save_food_entry.title.' },
                description: { type: 'string', description: 'Same as save_food_entry.description.' },
                datetime: { type: 'string', description: 'ISO datetime "YYYY-MM-DD HH:mm:ss". Defaults to the current local time if omitted.' },
                meal: { type: 'string', enum: MEAL_VALUES as unknown as string[] },
                calories: { type: 'number' },
                protein_g: { type: 'number' },
                carbs_g: { type: 'number' },
                fat_g: { type: 'number' },
                ai_confidence: { type: 'string', enum: CONFIDENCE_VALUES as unknown as string[] },
                citations: {
                  type: 'array',
                  description: 'Same as save_food_entry.citations — required per-entry.',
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
            description:
              'When true, images from the most recent user turn are attached to ALL entries in this batch. Use when the user shared a single photo covering several items (e.g. a tray with multiple snacks).',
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
        'Modify a SINGLE entry. Use the entry_id from the conversation context (today\'s entries list or a prior list_entries call). Pass only the fields that change. SERVER GUARDRAIL (devnote #88): if the user is RENAMING the title, the new title must have token overlap with their current message — the same scope rule as save_food_entry applies. For TWO OR MORE updates in one user message ("move these to yesterday", "change all of these to lunch"), prefer update_food_entries.',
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
      name: 'update_food_entries',
      description:
        'Bulk-update multiple entries in one tool call. Use whenever the user asks to change two or more entries at once — "move these to yesterday\'s dinner", "switch all of these to snack", "bump the calories on these by 50". Each item carries its own entry_id plus only the fields that change. Server writes them sequentially with a short pacing delay so NocoDB\'s rate limiter doesn\'t drop updates mid-batch. Returns per-item failure positions in `failed_indices` if any couldn\'t be applied. SERVER GUARDRAIL (devnote #88): if you\'re renaming titles, the same current-message-only rule applies as save_food_entries — invented titles from prior turns will be REJECTED.',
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
                datetime: { type: 'string', description: 'ISO datetime "YYYY-MM-DD HH:mm:ss". When moving an entry to a different day, set the date portion here.' },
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
        required: ['entries'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_food_entry',
      description: 'Remove a SINGLE entry from the log. For removing two or more entries at once, prefer delete_food_entries — fewer tool rounds and matches the user\'s "delete all the X" request shape.',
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
        'Bulk-delete entries by ID. Use this when the user asks to remove more than one entry at a time — e.g. "delete all the garden salad entries", "remove those test entries", "they\'re not real, get rid of them". Combine with list_entries first when you need to find candidates by name. Returns the rows that were deleted (parallel to delete_food_entry\'s `before`) so the chat can summarise what was removed without a second list call.',
      parameters: {
        type: 'object',
        properties: {
          entry_ids: {
            type: 'array',
            items: { type: 'number' },
            description: 'IDs of the entries to remove. Order does not matter; duplicates are deduped server-side.',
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
  // ───── Saved-Meal tools (devnote #55) ─────────────────────────────
  {
    type: 'function',
    function: {
      name: 'list_saved_meals',
      description:
        'List the user\'s saved-meal TEMPLATES (the Meals table — distinct from FoodEntries which are individual logs). Use this to find a meal when the user says "log my usual X" / "submit my usual X", asks "what meals do I have saved", or wants to pick from their saved list. Returns id + title + brief description + macros + usage count.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description:
              'Optional fuzzy filter — matched against Title, Description, and Tags. Use to resolve "my usual salad" to a specific saved meal.',
          },
          sort: {
            type: 'string',
            enum: ['recent', 'usage'],
            description:
              '"recent" (default) sorts by CreatedAt desc; "usage" sorts by UsageCount desc — useful when the user references "the one I usually log".',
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
        'Create a saved-meal template the user can log quickly later. Call this when the user explicitly asks to save a meal ("save this as a meal", "remember this", "save my usual lunch"). If source_entry_id is provided, the server seeds title/description/macros from that FoodEntry — useful for "save my last lunch as a meal".',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: 'AP Title Case label (≤ 50 chars), same casing rule as save_food_entry.title.',
          },
          description: {
            type: 'string',
            description: 'Light markdown — same style as save_food_entry.description.',
          },
          kcal: { type: 'number' },
          p: { type: 'number' },
          c: { type: 'number' },
          f: { type: 'number' },
          tags: {
            type: 'string',
            description: 'Optional comma-separated tags (e.g. "salad,lunch") for filtering.',
          },
          source_entry_id: {
            type: 'number',
            description:
              'Optional FoodEntry.Id to inherit defaults from. When set, the server reads that row\'s Title / Description / macros and uses them where the explicit args are missing. Use for "save my last X as a meal" where the explicit args from the user are sparse.',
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
        "Submit a saved meal as a fresh FoodEntry. Increments the meal's UsageCount on success.\n\n" +
        "If no modifier is given, the server copies the meal's Title / Description / macros into the new FoodEntry as-is.\n\n" +
        "If a modifier IS given, YOU (the AI) do the math, NOT the server. The modifier is a single natural-language string covering BOTH proportional scaling ('twice as much', '50% more', 'half') AND ingredient changes ('without cheese', 'minus dressing', 'extra avocado'). Read the meal's description to know what's in it; reason about the modifier's effect on each macro; pass the adjusted values via the override params (title, description, calories, protein_g, carbs_g, fat_g). The override params are otherwise omitted.\n\n" +
        "Examples:\n" +
        "  • 'log my usual salad'\n" +
        "      → log_saved_meal({ meal_id: <id> })\n" +
        "  • 'log my usual salad but with 50% more dressing'\n" +
        "      → reason: salad description says ~3 tbsp blue-cheese (~150 kcal, ~16g fat); 50% more = +75 kcal, +8g fat; macros become kcal+75, fat+8.\n" +
        "      → log_saved_meal({ meal_id, modifier: 'with 50% more dressing', title: 'Garden Salad (more dressing)', description: '**Garden salad** with iceberg lettuce, tomato, red onion, croutons, and **~4½ tbsp** (50% more) blue-cheese dressing.', calories: 395, protein_g: 8, carbs_g: 22, fat_g: 30 })\n" +
        "  • 'log my usual salad without the cheese'\n" +
        "      → reason: subtract the cheese contribution (~110 kcal, ~9g fat from blue-cheese dressing's cheese fraction).\n" +
        "      → log_saved_meal({ meal_id, modifier: 'without cheese', title: 'Garden Salad (no cheese)', description: '**Garden salad** with iceberg lettuce, tomato, red onion, croutons, and a light blue-cheese-style vinaigrette **(no cheese)**.', calories: 210, protein_g: 5, carbs_g: 21, fat_g: 13 })\n" +
        "  • 'I had two of my usual breakfast burritos'\n" +
        "      → reason: 2× across all macros.\n" +
        "      → log_saved_meal({ meal_id, modifier: 'had two', title: 'Breakfast Burrito (×2)', description: '**Two breakfast burritos** — same as saved (×2 portion).', calories: <2×kcal>, ... })\n\n" +
        "TRADE-OFF: when a modifier is present, accuracy depends on YOUR reasoning over the meal's description. If the user gives precise quantities ('100g extra chicken', '50% less rice'), use them. If the modifier is vague, give your best estimate and set ai_confidence='low'.",
      parameters: {
        type: 'object',
        properties: {
          meal_id: { type: 'number' },
          modifier: {
            type: 'string',
            description:
              'Optional free-form change ("with 50% more dressing", "without cheese", "had two", "double the chicken"). When set, you must also pass the adjusted-macros / title / description override params below.',
          },
          meal_type: {
            type: 'string',
            enum: MEAL_VALUES as unknown as string[],
            description: 'Breakfast / Lunch / etc. Defaults to inferred-from-time (same heuristic as save_food_entry).',
          },
          at_time: {
            type: 'string',
            description: 'When the meal was eaten. ISO local string. Defaults to now.',
          },
          // Adjusted-value overrides — only set when a modifier is in play.
          title: {
            type: 'string',
            description: "Override the entry's Title — typically the saved meal's title with a parenthetical note (e.g. 'Garden Salad (no cheese)', 'Breakfast Burrito (×2)'). AP Title Case.",
          },
          description: {
            type: 'string',
            description: 'Override the FoodEntry description with markdown that reflects the modifier inline (e.g. **with 50% more dressing**, **(no cheese)**). Same markdown style as save_food_entry.description.',
          },
          calories: { type: 'number', description: 'Adjusted Calories.' },
          protein_g: { type: 'number', description: 'Adjusted Protein in grams.' },
          carbs_g: { type: 'number', description: 'Adjusted Carbs in grams.' },
          fat_g: { type: 'number', description: 'Adjusted Fat in grams.' },
          ai_confidence: {
            type: 'string',
            enum: CONFIDENCE_VALUES as unknown as string[],
            description: "Confidence in the modifier-adjusted estimate. Use 'low' when the modifier is vague.",
          },
        },
        required: ['meal_id'],
      },
    },
  },
]

export interface ToolResult {
  ok: boolean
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
  /**
   * The user's MOST RECENT message — passed to the save/update
   * validators (devnote #88) so the server can reject tool calls that
   * try to log items the user didn't name in their current turn.
   * After three rounds of prompt-only rules failing to stop the
   * hallucination, this is the hard guardrail.
   */
  currentUserMessage?: {
    text: string
    hasImages: boolean
  }
}

// ─── HARD GUARDRAIL VALIDATOR (devnote #88) ────────────────────────────
//
// Three prompt-rule iterations (#76, #84, #85) failed to stop the model
// from bundling prior-turn items into save_food_entries. This validator
// runs BEFORE any NocoDB write and rejects calls whose proposed entries
// don't have meaningful token overlap with the user's most-recent
// message text.
//
// Rules:
//   - "log all those" / "log everything" / "yes log them" / "do it"
//     (catch-all phrases) → skip validation. User is authorizing
//     prior-turn discussion.
//   - Image-only message + short text → cap at 2 entries (can't
//     verify what's in a photo; trust the model but limit blast).
//   - Otherwise → for each proposed entry, tokenize title and require
//     ≥50% of those tokens appear in the user-message tokens.
//   - Singular tool: any failure → reject whole call.
//   - Bulk tool: MORE THAN 1 failure → reject whole batch (per Joe's
//     spec — one stray entry might be a model judgement call, but two+
//     is bundling history).

const CATCH_ALL_RE =
  /\b(log|save|delete|update|move)\s+(all|every|those|them|these)\b|\blog\s+it\b|\bsave\s+it\b|\bdo\s+it\b|\bdo\s+that\b|\b(yes|yeah|yup|sure|okay?|correct|right|sounds\s+good)\b/i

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
  const titleTokens = tokenize(title)
  const descTokens = tokenize(description)
  // Prefer title tokens for the threshold; fall back to description
  // when the title is empty / generic.
  const candidate = titleTokens.size > 0 ? titleTokens : descTokens
  if (candidate.size === 0) return false
  let hits = 0
  for (const t of candidate) {
    if (userTokens.has(t)) hits++
  }
  return hits / candidate.size >= 0.5
}

interface ValidationResult {
  ok: boolean
  rejection?: string
}

export function validateSaveAgainstUserMessage(
  toolName: string,
  args: Record<string, unknown>,
  current: ToolContext['currentUserMessage'],
): ValidationResult {
  // No current-message context (shouldn't happen in production but be
  // defensive — never block the call due to missing infra).
  if (!current) return { ok: true }

  const userText = (current.text ?? '').trim()
  const hasImages = current.hasImages

  // Catch-all override — the user explicitly authorized acting on
  // prior-turn discussion. Skip validation entirely.
  if (userText && CATCH_ALL_RE.test(userText)) {
    return { ok: true }
  }

  const isBulk = toolName === 'save_food_entries' || toolName === 'update_food_entries'
  const entries: Record<string, unknown>[] = isBulk
    ? Array.isArray(args.entries)
      ? (args.entries as Record<string, unknown>[])
      : []
    : [args]

  // Image-only message → cap at 2 entries; can't token-match the photo.
  if (hasImages && userText.length < 30) {
    if (entries.length > 2) {
      return {
        ok: false,
        rejection: `REJECTED (server guardrail #88): image-only message can log at most 2 items, got ${entries.length}. The model may be bundling prior-turn items. Ask the user to clarify which items they want logged from the photo.`,
      }
    }
    return { ok: true }
  }

  // No text and no images — can't validate, refuse rather than guess.
  const userTokens = tokenize(userText)
  if (userTokens.size === 0 && !hasImages) {
    return {
      ok: false,
      rejection: `REJECTED (server guardrail #88): user's current message has no food-item text and no images. Ask the user what to log.`,
    }
  }

  const failedTitles: string[] = []
  for (const e of entries) {
    const title = typeof e.title === 'string' ? e.title : ''
    const desc = typeof e.description === 'string' ? e.description : ''
    if (!titleMatchesText(title, desc, userTokens)) {
      failedTitles.push(title || desc.slice(0, 40) || '(unnamed)')
    }
  }

  if (failedTitles.length === 0) return { ok: true }

  // Singular tool: any failure → reject.
  if (!isBulk) {
    return {
      ok: false,
      rejection: `REJECTED (server guardrail #88): "${failedTitles[0]}" was not mentioned in the user's most recent message ("${userText.slice(0, 100)}..."). Only log items the user explicitly named in their current message. If the user wants to log something from earlier discussion, they must say "log all of those" or similar.`,
    }
  }

  // Bulk tool: MORE than 1 failure → reject entire batch.
  if (failedTitles.length > 1) {
    return {
      ok: false,
      rejection: `REJECTED (server guardrail #88): ${failedTitles.length} of ${entries.length} items not mentioned in the user's most recent message: ${failedTitles.map((t) => `"${t}"`).join(', ')}. This looks like prior-turn bundling — the user mentioned a different set. Retry with only the items the user named in their current message, or ask the user explicitly which items to log.`,
    }
  }

  // Exactly 1 failure in a bulk call — model judgement call (item
  // user named in a clarifier the model interpreted slightly off).
  // Allow but log for visibility.
  console.warn(
    `[guardrail #88] bulk ${toolName} allowed with 1 unmatched item "${failedTitles[0]}" — within tolerance.`,
  )
  return { ok: true }
}
// ───────────────────────────────────────────────────────────────────────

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

  // Hard guardrail (devnote #88): for any save/update of food entries,
  // reject calls whose proposed items aren't grounded in the user's
  // CURRENT message. Bypassed for catch-all phrases and image-only
  // messages (capped to 2 items). Returns a tool-result error that
  // the AI sees on its next loop iteration so it can apologize and
  // ask for clarification instead of looping.
  if (
    name === 'save_food_entry' ||
    name === 'save_food_entries' ||
    name === 'update_food_entry' ||
    name === 'update_food_entries'
  ) {
    const v = validateSaveAgainstUserMessage(name, args, ctx.currentUserMessage)
    if (!v.ok) {
      console.warn(`[guardrail #88] ${name} REJECTED — ${v.rejection}`)
      return { ok: false, error: v.rejection ?? 'rejected by server guardrail' }
    }
  }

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
        return { ok: false, error: 'entries array required' }
      }
      const attachImages = args.attach_recent_images === true
      const carried = attachImages && ctx.recentUserAttachments?.length
        ? ctx.recentUserAttachments
        : null
      const entriesOut: Record<string, unknown>[] = []
      const failedIndices: number[] = []
      const PACING_MS = 350
      for (let i = 0; i < rawEntries.length; i++) {
        const e = rawEntries[i] as Record<string, unknown>
        try {
          const fields = normalizeArgs(e, ctx.clientNow, /* defaultDateTime */ true)
          if (carried) fields.Photos = carried
          const created = (await createRecord(tableId, fields)) as { Id: number }
          const fetched = await listRecords<Record<string, unknown>>(tableId, {
            where: `(Id,eq,${created.Id})`,
            limit: 1,
          })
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

    if (name === 'update_food_entries') {
      // Bulk variant of update_food_entry (devnote #80). Same pacing
      // as save_food_entries — sequential writes with a 350ms gap
      // between each so a 5-entry "move all of these to yesterday"
      // batch doesn't trip NocoDB's per-IP throttler.
      const rawEntries = Array.isArray(args.entries) ? args.entries : []
      if (rawEntries.length === 0) {
        return { ok: false, error: 'entries array required' }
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
          })
          const before = beforeList.list[0]
          const { entry_id: _eid, ...rest } = e
          void _eid
          const fields = normalizeArgs(rest as Record<string, unknown>, ctx.clientNow)
          await updateRecord(tableId, id, fields)
          const afterList = await listRecords<Record<string, unknown>>(tableId, {
            where: `(Id,eq,${id})`,
            limit: 1,
          })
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
      if (!Number.isFinite(id)) return { ok: false, error: 'entry_id required' }
      const beforeList = await listRecords<Record<string, unknown>>(tableId, {
        where: `(Id,eq,${id})`,
        limit: 1,
      })
      const before = beforeList.list[0]
      await deleteRecord(tableId, id)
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
        return { ok: false, error: 'entry_ids must be a non-empty array of numbers' }
      }
      // Snapshot every row first so the chat card can show what was
      // removed (parallel to delete_food_entry's `before`). One list
      // call covers the lot — Id IN (1,2,3,...) via NocoDB's `in` op.
      const where = `(Id,in,${ids.join(',')})`
      const snapshotResp = await listRecords<Record<string, unknown>>(tableId, {
        where,
        limit: Math.max(1, ids.length),
      })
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
          await deleteRecord(tableId, id)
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
      // Paginate (devnote #90) — a wide date range can easily blow
      // past NocoDBs single-page 100-row cap; the previous limit:200
      // was actually 100 in practice and the AI was getting a
      // truncated view of the users history.
      const result = await listAllRecords<Record<string, unknown>>(tableId, {
        where: where || undefined,
        sort: '-DateTime',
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

    // ───── Saved-Meal tool branches (devnote #55) ────────────────────
    if (name === 'list_saved_meals') {
      const mealsTable = tableIds.meals()
      const q = typeof args.query === 'string' ? args.query.trim() : ''
      const sort = args.sort === 'usage' ? '-UsageCount,-CreatedAt' : '-CreatedAt'
      const where = q
        ? `(Title,like,%${q}%)~or(Description,like,%${q}%)~or(Tags,like,%${q}%)`
        : undefined
      const result = await listRecords<Record<string, unknown>>(mealsTable, {
        where,
        sort,
        limit: 50,
      })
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
        })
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
        Title: pickString(args.title, seed.Title) || 'Untitled',
        Description: pickString(args.description, seed.Description) ?? '',
        Calories: pickNumber(args.kcal, seed.Calories) ?? 0,
        Protein: pickNumber(args.p, seed.Protein) ?? 0,
        Carbs: pickNumber(args.c, seed.Carbs) ?? 0,
        Fat: pickNumber(args.f, seed.Fat) ?? 0,
        Tags: typeof args.tags === 'string' ? args.tags : '',
        UsageCount: 0,
      }
      const created = (await createRecord(mealsTable, fields)) as Record<string, unknown>
      return { ok: true, action: 'meal_saved', meal: { ...fields, Id: created.Id } }
    }

    if (name === 'log_saved_meal') {
      const mealId = Number(args.meal_id)
      if (!Number.isFinite(mealId)) return { ok: false, error: 'meal_id required' }
      const mealsTable = tableIds.meals()
      const mealRow = await listRecords<Record<string, unknown>>(mealsTable, {
        where: `(Id,eq,${mealId})`,
        limit: 1,
      })
      const meal = mealRow.list[0]
      if (!meal) return { ok: false, error: `meal ${mealId} not found` }

      const modifier = typeof args.modifier === 'string' ? args.modifier.trim() : ''
      // Override-or-fallback. When the AI passes a modifier it MUST also
      // pass the adjusted overrides (per the tool description); the AI is
      // the one doing the math now (devnote #55 spec change). When the
      // modifier is absent, every override is absent too and we fall back
      // to the saved-meal's values verbatim — pure as-is copy.
      const title = pickString(args.title, meal.Title) ?? 'Untitled'
      let description = pickString(args.description, meal.Description) ?? ''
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
      const created = (await createRecord(entryTable, fields)) as { Id: number }
      const entryFetched = await listRecords<Record<string, unknown>>(entryTable, {
        where: `(Id,eq,${created.Id})`,
        limit: 1,
      })

      // Bump UsageCount so most-logged sort surfaces favourite meals.
      // Best-effort — failure here doesn't block the entry insert.
      try {
        await updateRecord(mealsTable, mealId, {
          UsageCount: Number(meal.UsageCount ?? 0) + 1,
        })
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

    return { ok: false, error: `unknown tool: ${name}` }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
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
