export type MealType = 'Breakfast' | 'Lunch' | 'Dinner' | 'Snack' | 'Drink'

export type ChatRole = 'user' | 'assistant' | 'system' | 'tool'

export interface ChatImagePart {
  type: 'image_url'
  image_url: { url: string }
}

export interface ChatTextPart {
  type: 'text'
  text: string
}

export type ChatContentPart = ChatTextPart | ChatImagePart

export interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

/**
 * One element of the chat history. Mirrors the OpenAI/OpenRouter message shape
 * so the array can be sent verbatim to the model.
 *
 * Display rules:
 *  - role:'user'                       -> right-aligned bubble
 *  - role:'assistant' with content     -> left-aligned bubble (markdown)
 *  - role:'assistant' with tool_calls  -> render an EventCard per tool call
 *                                         (paired with the matching tool result)
 *  - role:'tool'                       -> not rendered directly; provides the
 *                                         result that the EventCard reads
 */
export interface ChatMessage {
  id: string
  role: ChatRole
  content: string | ChatContentPart[] | null
  tool_calls?: ToolCall[]
  tool_call_id?: string
  createdAt: number
  /**
   * Marker set by the client when the server's soft-watchdog cut this
   * turn short (#127). The renderer reads it to attach a "Continue"
   * button under the bubble; tapping the button sends a regular
   * "continue" message that the AI handles via BASE_SYSTEM's TIME
   * BUDGET section. Server-side never sees this flag — it's purely a
   * client-render hint on top of the persisted message.
   */
  pendingContinuation?: boolean
}

/** A source backing a calorie/macro estimate. Tier 1 (label photo) is the
 *  highest quality; tier 6 (training knowledge) is the lowest. */
export interface Citation {
  tier: 1 | 2 | 3 | 4 | 5 | 6
  title: string
  url?: string
  /** Free-form short note: "Brand official", "USDA FDC entry #12345", etc. */
  source_type?: string
  snippet?: string
}

export interface FoodEntry {
  Id?: number
  /** Short label for list views, e.g. "Chick-fil-A breakfast". When the
   *  AI doesn't supply one we derive it from Description at display time. */
  Title?: string | null
  /** ISO-ish "YYYY-MM-DD HH:mm:ss" stored in NocoDB DateTime column */
  DateTime: string
  Meal: MealType
  Description: string
  Calories: number
  Protein_g: number
  Carbs_g: number
  Fat_g: number
  AI_Confidence: 'low' | 'medium' | 'high'
  /** JSON-serialized array of Citation objects in NocoDB; parsed on read. */
  Citations?: Citation[] | string | null
  /** NocoDB Attachment column (multi). Read shape: array of metadata with
   *  fresh signedUrls; legacy/serialized rows can come back as a string. */
  Photos?: NocoAttachmentMeta[] | string | null
  CreatedAt?: string
  UpdatedAt?: string
}

/** Derive a short list-view label from Description when Title is empty.
 *  Behaviour: prefer the first sentence; cap at 60 chars on a word boundary,
 *  then run through Title Case so the fallback matches the casing rule
 *  applied to AI-generated titles (devnote #48).
 *  Stored Titles also get run through toTitleCase at render time
 *  (devnote #59) so legacy sentence-case rows displayed via cached
 *  chat-tool snapshots benefit from the new style without re-saving. */
export function deriveEntryTitle(entry: { Title?: string | null; Description?: string }): string {
  const t = (entry.Title ?? '').trim()
  if (t) return toTitleCase(t)
  const desc = (entry.Description ?? '').trim()
  if (!desc) return 'Untitled'
  const firstSentence = desc.split(/(?<=[.!?])\s/)[0] ?? desc
  let candidate: string
  if (firstSentence.length <= 60) {
    candidate = firstSentence
  } else {
    const trimmed = firstSentence.slice(0, 60)
    const lastSpace = trimmed.lastIndexOf(' ')
    candidate = (lastSpace > 24 ? trimmed.slice(0, lastSpace) : trimmed) + '…'
  }
  return toTitleCase(candidate)
}

/** Words that stay lowercase in AP-style title case unless they're the
 *  first or last word. */
const TITLE_CASE_LOWERCASE_WORDS = new Set([
  'a', 'an', 'the',
  'and', 'as', 'but', 'or', 'nor', 'so', 'yet',
  'at', 'by', 'for', 'in', 'of', 'on', 'per', 'to', 'up', 'via', 'with',
  'from', 'into', 'onto', 'over', 'than',
])

/**
 * AP-style title case for food-entry titles (devnote #48).
 *
 * Rules:
 *  - Capitalize the first letter of the first and last word.
 *  - Capitalize every other word EXCEPT short articles / prepositions /
 *    conjunctions (the lowercase set above).
 *  - Preserve internal casing of multi-cap brand names ("Uber Eats",
 *    "iPhone", "McDonald's") — if a word already has uppercase letters
 *    past index 0 we leave it alone.
 *  - Preserve content inside parentheses verbatim — that's where foreign-
 *    language clarifiers live ("(Burrito de pollo)") and we shouldn't
 *    Title-Case those.
 */
export function toTitleCase(input: string): string {
  if (!input) return input
  const tokens: string[] = []
  // Tokenize so we can handle parenthetical groups as opaque blocks.
  const re = /(\([^)]*\))|(\s+)|([^\s()]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(input)) !== null) tokens.push(m[0])
  // Identify first/last "word" token (not whitespace, not paren group).
  const wordIdx = tokens
    .map((t, i) => (/^\s+$|^\(/.test(t) ? -1 : i))
    .filter((i) => i >= 0)
  const first = wordIdx[0]
  const last = wordIdx[wordIdx.length - 1]
  return tokens
    .map((tok, i) => {
      if (/^\s+$/.test(tok)) return tok
      if (/^\(/.test(tok)) return tok
      const lower = tok.toLowerCase()
      const hasInternalUpper = /[A-Z]/.test(tok.slice(1))
      // Don't touch tokens with internal uppercase (brand-cased names).
      if (hasInternalUpper) return tok
      const isFirstOrLast = i === first || i === last
      if (!isFirstOrLast && TITLE_CASE_LOWERCASE_WORDS.has(lower)) return lower
      // Find first letter and capitalize it (handles a leading apostrophe
      // or quote — not common for food but cheap to support).
      const firstLetter = tok.search(/[a-zA-Z]/)
      if (firstLetter < 0) return tok
      return (
        tok.slice(0, firstLetter) +
        tok[firstLetter].toUpperCase() +
        tok.slice(firstLetter + 1).toLowerCase()
      )
    })
    .join('')
}

export interface NocoAttachment {
  url: string
  title?: string
  mimetype?: string
  size?: number
}

/**
 * Stable categorisation of tool-execution failures (devnote #102).
 *
 *  - throttled       — NocoDB returned 429 (after retries); transient.
 *  - circuit_open    — client/server circuit breaker is open, request
 *                      was not attempted.
 *  - guardrail_rejected — server-side #88/#97 validator vetoed.
 *  - not_found       — entry/meal id doesn't exist.
 *  - invalid_args    — args fail schema/normalisation.
 *  - network         — fetch-level failure (DNS, abort, generic 5xx).
 *  - unknown         — fell through every classifier; investigate.
 *
 * The string is also exposed to the AI in the tool result so it can
 * follow the explicit policy in BASE_SYSTEM (#102): stop retrying on
 * throttled/circuit_open, explain guardrail_rejected, etc.
 */
export type ToolErrorType =
  | 'throttled'
  | 'circuit_open'
  | 'guardrail_rejected'
  | 'not_found'
  | 'invalid_args'
  | 'network'
  | 'unknown'

/** Result payload returned from a save/update/delete/list tool, parsed from the tool message. */
export interface ToolResult {
  ok: boolean
  /** Failure category — only present when ok=false. AI uses this to
   *  follow the #102 tool-error policy in BASE_SYSTEM. */
  error_type?: ToolErrorType
  /** Short message intended for the user's next chat-bubble — the AI
   *  is told to surface this to the user verbatim or paraphrase
   *  closely. Always present when ok=false. */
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
    | 'web_search'
    | 'food_saved'
    | 'water'
    | 'water_deleted'
  water?: { Id: number; Date: string; oz: number }
  entry?: FoodEntry
  before?: FoodEntry
  entries?: FoodEntry[]
  /** save_food_entries (#77) / update_food_entries (#80): write counts and per-index failures. */
  logged_count?: number
  failed_indices?: number[]
  /** update_food_entries (#80): pre-update snapshots, parallel to `entries` after-state. */
  before_entries?: FoodEntry[]
  /** update_food_entries: how many rows actually got updated. */
  updated_count?: number
  /** delete_food_entries (devnote #65): snapshots of every removed row. */
  before_many?: FoodEntry[]
  /** delete_food_entries: how many rows actually got deleted. */
  deleted_count?: number
  /** delete_food_entries: per-id failure detail, if any. */
  failed_ids?: number[]
  devnote?: DevNote
  /** web_search (#116) — Tavily result snippet. */
  web_search?: {
    query: string
    answer?: string
    results: Array<{ title: string; url: string; content: string }>
  }
  error?: string
}

export type DevNoteType = 'bug' | 'feature' | 'note'
export type DevNoteSeverity = 'low' | 'medium' | 'high'
export type DevNoteStatus = 'open' | 'fixed' | 'wontfix'

export interface DevNote {
  Id?: number
  Title: string
  Description?: string
  Type: DevNoteType
  Severity: DevNoteSeverity
  Status: DevNoteStatus
  Source: 'manual' | 'ai' | 'auto'
  Page?: string
  UserAgent?: string
  CreatedAt?: string
  /** NocoDB-hosted attachment metadata. Read-only on the client; the
   *  signedUrl regenerates on every fetch. */
  Attachment?: NocoAttachmentMeta[] | string | null
}

/**
 * #144 — user-facing changelog entry. Server-side projection of a
 * DevNote with the dev jargon stripped: just the bits a user needs
 * to understand "what changed". Built from DevNotes where
 * Status=fixed, Severity in [high, medium], Type in [bug, feature],
 * created within the last 60 days. The server does the
 * filter+project; the client renders.
 */
export interface ChangelogEntry {
  id: number
  title: string
  /** First sentence of Description, or empty string if Description missing. */
  summary: string
  type: 'bug' | 'feature'
  severity: 'high' | 'medium'
  /** ISO 8601 string, server-resolved from CreatedAt. */
  createdAt: string
}

/** Attachment metadata as returned by NocoDB on read. NocoDB regenerates
 *  the signedUrl on every fetch — the unsigned `url` is S3 403. */
export interface NocoAttachmentMeta {
  url?: string
  signedUrl?: string
  title?: string
  mimetype?: string
  size?: number
  width?: number
  height?: number
}

/**
 * A user-saved meal: a reusable template that can be quickly logged as
 * a FoodEntry (devnote #55). Distinct from FoodEntry — a Meal is a
 * recipe / pattern; logging it inserts a fresh FoodEntry that copies
 * the meal's macros (optionally scaled or AI-adjusted via a modifier).
 *
 * Note: macro columns are `Protein` / `Carbs` / `Fat` (without the `_g`
 * suffix that FoodEntries uses) — chosen to match the spec for the new
 * table. Both shapes are real; the macro-scale tools that bridge them
 * map between the two.
 */
export interface Meal {
  Id?: number
  Title: string
  Description?: string
  Calories: number
  Protein: number
  Carbs: number
  Fat: number
  /** Free-form comma-separated tags ("salad,breakfast"). */
  Tags?: string | null
  /** Incremented every time this meal is logged via log_saved_meal. */
  UsageCount?: number
  Photos?: NocoAttachmentMeta[] | string | null
  CreatedAt?: string
  UpdatedAt?: string
}

/** One row from the ChatHistory table — a single message. */
export interface ChatHistoryRow {
  Id: number
  Role: ChatRole
  Content: string | null
  Attachments?: NocoAttachmentMeta[] | string | null
  ToolCalls?: string | null
  ToolCallId?: string | null
  CreatedAt?: string
}
