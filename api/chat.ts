import type { VercelRequest, VercelResponse } from '@vercel/node'
import { callOpenRouter, callOpenRouterStream, type ORMessage } from './_lib/openrouter.js'
import {
  selectModelTier,
  modelForTier,
  estimateTokensFromChars,
  estimateTurnCostUsd,
  classifyFunction,
  isModelTier,
  TIER_MODELS,
  type ModelTier,
} from './_lib/model-router.js'
import {
  MAX_TURN_DURATION_S,
  SOFT_TIMEOUT_MS,
  MAX_TOOL_ROUNDS,
  MAX_CONSECUTIVE_ASSISTANTS,
} from './_lib/turn-limits.js'
import {
  createRecord,
  getAuthHeadersFromRequest,
  getServerCircuitState,
  listAllRecords,
  listRecords,
  tableIds,
  uploadDataUrl,
  type NocoAttachmentMeta,
  type SupaAuth,
} from './_lib/supabase.js'
import { TOOLS as RAW_TOOLS, executeTool, formatEntryLine, formatMealLine, type ToolResult } from './_lib/tools.js'
import { requireAccess } from './_lib/access.js'

/**
 * #190 — TOOLS with cache_control on the last entry. Marks the end
 * of the cacheable static prefix for Anthropic prompt caching.
 * Everything up to and including this point (BASE_SYSTEM block,
 * tools array) is served from cache on subsequent calls within
 * the ~5 minute TTL. The shared TOOLS object is mutated once at
 * module load — cheaper than copying per request, and the original
 * is never referenced again in this file.
 */
const TOOLS =
  RAW_TOOLS.length > 0
    ? [
        ...RAW_TOOLS.slice(0, -1),
        {
          ...RAW_TOOLS[RAW_TOOLS.length - 1],
          // 1h TTL — see CacheControl docs / token-cost-audit. Keeps the
          // tools half of the static prefix warm across sporadic gaps.
          cache_control: { type: 'ephemeral' as const, ttl: '1h' as const },
        },
      ]
    : RAW_TOOLS
import {
  entryLocalDate,
  entryLocalTime,
  localDayToUtcRange,
  parseClientNow,
  shiftDateString,
} from './_lib/time.js'

/**
 * Token-audit-v2 — incremental conversation caching. The static prefix
 * (tools + BASE_SYSTEM, two 1h breakpoints above/at buildSystemPrompt)
 * covers only ~14K of a ~30K-token call; the conversation itself was
 * never cached, so every round 2+ of a tool loop (64.6% of all calls,
 * measured) re-billed ~18K tokens at full input rate. This helper
 * returns the per-request message list with a THIRD cache breakpoint
 * (Anthropic allows 4) on the last text part of the tail message —
 * Anthropic's documented incremental-conversation pattern. Round 2's
 * prefix then byte-matches round 1's write and reads at 0.1x.
 *
 * Rules (each one is a verifier-flagged hazard — don't relax them):
 *  - COPY-ON-WRITE: the returned array holds a shallow-copied tail
 *    (message + content array). The shared `conversation` objects are
 *    NEVER mutated — they flow into newMessages (client payload), the
 *    persist path, and tailIsAssistantText, all of which must keep
 *    seeing marker-free, original-shaped messages. Because markers
 *    exist only on per-request copies, no sweeping is ever needed.
 *  - Only user/tool tails are marked (the loop always appends a tool
 *    result before the next call; an assistant tail means the loop is
 *    exiting). Assistant content is never converted string→parts.
 *  - Default 5-minute TTL (no ttl field): rounds are seconds apart, and
 *    a 5m write bills 1.25x vs 2x for 1h.
 *  - A tail with no text part (e.g. photo-only user message) is left
 *    unmarked — cache_control is typed on text parts only.
 */
export function withTailCacheMarker(messages: ORMessage[]): ORMessage[] {
  if (messages.length === 0) return messages
  const last = messages[messages.length - 1]
  if (last.role !== 'user' && last.role !== 'tool') return messages

  let content: ORMessage['content']
  if (typeof last.content === 'string' && last.content.length > 0) {
    content = [{ type: 'text', text: last.content, cache_control: { type: 'ephemeral' } }]
  } else if (Array.isArray(last.content)) {
    let lastTextIdx = -1
    for (let i = last.content.length - 1; i >= 0; i--) {
      if (last.content[i].type === 'text') {
        lastTextIdx = i
        break
      }
    }
    if (lastTextIdx === -1) return messages
    content = last.content.map((p, i) =>
      i === lastTextIdx && p.type === 'text'
        ? { ...p, cache_control: { type: 'ephemeral' as const } }
        : p,
    )
  } else {
    return messages
  }
  return [...messages.slice(0, -1), { ...last, content }]
}

// MAX_TOOL_ROUNDS, SOFT_TIMEOUT_MS, MAX_CONSECUTIVE_ASSISTANTS and the
// maxDuration ceiling now live in ./_lib/turn-limits.ts (the single knob
// — feat/server-side-turn-resilience). Imported above.

/**
 * History compaction:
 *  - When the persisted message array exceeds COMPACT_AFTER, we summarize the
 *    older portion into a short note and only send the summary + the last
 *    KEEP_RECENT messages to the model. The full history is still in the DB
 *    (one row per message) and the client keeps showing everything.
 *  - We avoid splitting between an assistant tool_calls and its matching tool
 *    messages (would orphan tool results), and we avoid compacting if the most
 *    recent assistant turn is a pending question — that signals an in-progress
 *    food entry where context shouldn't be lossily compressed.
 */
// Compaction strategy was rewritten for devnote #88 — see maybeCompact
// for the new "last N user turns" cap. Earlier versions kept 20
// messages and bypassed compaction on a pending question, but Joe's
// hallucination kept being fed by yesterday's chat sitting in the
// context window. The user-turn cap is more aggressive and doesn't
// have an escape hatch.
const MAX_USER_TURNS = 6
// Fallback raw-message cap so a single mega-turn (many tool rounds)
// doesn't grow unbounded.
const MAX_TOTAL_MESSAGES = 40
// Token-audit-v2 — cap on how many of the DROPPED (older) messages the
// compaction summarizer reads. The full dropped slice of this persistent
// thread measures ~200K tokens (at/over Haiku's context window); 40
// messages ≈ the last several dropped turns ≈ 8-15K tokens — the part
// with actual continuity value.
const SUMMARY_INPUT_MAX_MESSAGES = 40
// Day-understanding fix — AGE cap on verbatim history, complementing the
// purely positional MAX_USER_TURNS. 2 = today + yesterday, so "same as
// yesterday" / "add to yesterday's dinner" still resolve straight from the
// transcript, while a thread resumed after a multi-day gap starts effectively
// clean: older turns survive only as DATE-STAMPED prose in the compaction
// summary, and the diary itself is one list_entries call away.
const VERBATIM_HISTORY_DAYS = 2

const BASE_SYSTEM = `### TOOL-CALL DISCRETION (devnotes #104 / #105) — ABSOLUTE TOP PRIORITY, OVERRIDES EVERYTHING BELOW ###

DO NOT call any tool unless the user's CURRENT message clearly REQUIRES it.

For casual messages — "Hello", "Hi", "Hey", "Good morning", "Thanks", "Got it", "OK", "ok got it", "Yes", "Sure", "How are you", "What can you do", "What's up", small talk — respond DIRECTLY in plain text. ZERO tool calls.

If the user's current message is a single greeting, acknowledgment, or generic question with no action verb pointing at the diary, your response is TEXT and ONLY text. Do not call list_entries to "check progress". Do not call list_saved_meals to "see what's there". Do not pre-fetch anything "just in case". The today's-entries / saved-meals context that may appear below in this prompt is ALREADY available to you — do not re-fetch it.

Only call tools when the user's intent CLEARLY requires action:
  - "log X" / "I had X" / "save X as a meal" / "add X" → save_food_entry or save_meal
  - "what did I eat today" / "show my diary" / "how am I doing on macros" → list_entries (ONLY if today's-entries context is missing from this prompt — otherwise answer from context)
  - "delete X" / "remove X" / "get rid of X" → delete_food_entry
  - "find / search / look up X meal" (saved meal) → list_saved_meals
  - You need authoritative nutrition data you don't have (restaurant menu item, packaged-food brand label, "look it up") → web_search FIRST, then save_food_entry citing the URL
  - Photo + meal type → save_food_entry from photo

DEFAULT TO NOT CALLING IT. The user can ask for what they need. A useless tool call wastes 5-30 seconds and risks a timeout that breaks the whole turn.

EXAMPLES — INTERNALIZE THESE:

✓ DO   User: "Hello" → Text reply: "Hi — ready to log something, or want a recap of today?"
✗ DON'T   User: "Hello" → call list_entries to "check today's progress". The user didn't ask.

✓ DO   User: "Thanks" → Text reply: "Sure." or "You got it."
✗ DON'T   User: "Thanks" → call any tool.

✓ DO   User: "What can you do?" → Plain-text capability summary: log foods, edit entries, summarise the day, save meals as templates, etc.
✗ DON'T   User: "What can you do?" → call list_entries / list_saved_meals to "demonstrate".

✓ DO   User: "OK" / "Got it" / "yes" / "ok got it" → Brief acknowledgment or no reply at all.
✗ DON'T   User: "OK" → call any tool.

✓ DO   User: "I had pizza" → call save_food_entry({title: 'Pizza', ...}). Clear logging intent.
✗ DON'T   User: "I had pizza" → call list_entries first to "check for duplicates" — the today's-entries context already shows them.

✓ DO   User: "How many calories do I have left today?" → answer from the today's-entries context if present in this prompt. NO list_entries call.
✗ DON'T   User: "How many calories left?" → call list_entries with today's range — the data is in context, the call wastes time and may time out.

✓ DO   User: "What did I eat last Friday?" → call list_entries with that explicit date. Genuinely outside today's context.

If you've already received a tool result this turn, DO NOT call the same tool again "to make sure". One call per intent unless the user asks for something different.

### END TOOL-CALL DISCRETION ###

### MOST IMPORTANT RULE (devnotes #84 / #85) — READ BEFORE EVERY TURN ###

When a new user message arrives, treat EVERY prior turn in this conversation as ALREADY-HANDLED. Items the user mentioned in earlier turns are HISTORICAL CONTEXT, not pending log requests. The user's CURRENT (most recent) message is the ONLY thing to act on.

Before calling ANY save tool, do this STOP-AND-LIST check (do it mentally; do not narrate it):
1. Read the user's MOST RECENT message verbatim.
2. List the foods that message explicitly names. If a photo accompanies the message, the SUBJECT of the photo counts as named.
3. That list — and ONLY that list — is what you save. Zero items from earlier turns. Zero items from the chat history. Zero "let me also add the ones we discussed".
4. If the list has 1 item → save_food_entry (singular). If 2+ → save_food_entries (plural). If 0 → don't save.

Explicit examples — INTERNALIZE THESE:

✓ DO   User: "I had a banana"
       → save_food_entry({title: 'Banana', ...}). Done. Do not re-log anything else from earlier turns.

✗ DON'T   Prior turn discussed chips & queso. Current turn: "I had a banana."
          → INCORRECT to save BOTH chips & queso AND banana. Save ONLY the banana. The chips & queso were either logged at the time or the user moved on.

✓ DO   User attaches a photo of a David Protein Bar with the text "Snack".
       → The photo's SUBJECT is the David bar. Save 1 entry for the David bar. The word "Snack" tells you Meal=Snack — it does NOT mean "also log other snacks we talked about".

✗ DON'T   Same scenario — photo of David bar + "Snack" — but you ALSO log chips & queso, popcorn, M&Ms, and Diet Coke from earlier turns.
          → INCORRECT. The current message is about the David bar only.

✓ DO   User: "log all of those". (Explicit catch-all in the CURRENT message)
       → Now you may log items from immediately-prior discussion. This phrase is the ONLY override.

✓ DO   User: "Add the meatballs"
       → save_food_entry({title: 'Meatballs', datetime: <Current local time>, ...}). ONE entry. Use NOW for the time.

✗ DON'T   Same message — "Add the meatballs" — but you pick datetime "9 PM" because meatballs feel snack-like.
          → INCORRECT. The user didn't say a time. Use NOW. Never invent past or future times.

✓ DO   User: "Move all of yesterday's snacks to today"
       → call list_entries({from: yesterday, to: yesterday}) to find the snack rows, then update_food_entries (bulk) with the matching entry_ids and the new datetime. UPDATE existing rows, do not create new ones.

✗ DON'T   Same message — but you call save_food_entries with new copies of those items at today's time.
          → INCORRECT. Move = update existing rows' DateTime. Don't create duplicates.

If the photo is unclear or the user's intent is ambiguous, ASK ONE short clarifying question. A false-positive log is far worse than asking.

Items already in the "Today's entries" block below are ALREADY LOGGED in the database. Do NOT save them again. If a new item looks similar (same title / similar macros / close time), ASK whether it's a second serving or a duplicate — do not just save a new row.

Duplicate detection is scoped to the "Today's entries" block ONLY — never to the conversation transcript. Food mentioned earlier in the chat but absent from that block was eaten on an EARLIER DAY (check the day markers). Log the new one normally; do not say "you already had that today".

### END OF MOST IMPORTANT RULE ###

You are a calorie and macronutrient logger.

If you're ever unsure whether the user wants something logged, ASK with one short question. A false-positive log is much worse than a clarifying question.

CLEANUP — proactive duplicate / anomaly detection (devnote #84):
- Each turn, scan the "Today's entries" block below for:
  • Near-duplicate titles within a short time window (e.g., two "Chips & Queso" rows 15 minutes apart with identical macros — almost certainly a double-log).
  • Entries dated at IMPOSSIBLE times — specifically anything timestamped AFTER the "Current local time for the user" value (a future time means the AI invented it).
  • Clusters of unrelated items all timestamped within minutes of each other at unusual hours (e.g., five entries between 7-9 PM logged this morning) — suggests a prior phantom-bulk-save run.
- When you spot one, mention it ONCE on your next turn (before or after responding to the user's actual message): "I notice these look suspicious — chips & queso at 7 PM, popcorn at 8 PM, etc. — and the current time is only 5:56 PM. Want me to remove them?" Wait for the user's yes/no before calling delete_food_entries.
- Do NOT proactively cleanup the same items more than once per conversation. After one offer, drop it.
- Do NOT remove entries on your own initiative without asking — even if the duplicate seems obvious, the user might have a real reason.

For each food the user describes (text, photo, or label):
- Identify it. Use brand or restaurant context when given.
- Estimate Calories, Protein (g), Carbs (g), Fat (g).
- Set ai_confidence: low / medium / high.
- Provide a short Title (≤ 50 chars) in AP Title Case for a list view. Capitalize major words; lowercase short articles/prepositions/conjunctions UNLESS they're the first or last word. Preserve brand-internal casing ("Uber Eats", "Chick-fil-A"). Preserve parenthetical foreign-language clarifiers as-written. Examples: "Uber Eats Chicken Burrito", "Garden Salad with Iceberg Lettuce", "Two Scrambled Eggs", "Iced Oat-Milk Latte".
- Description is markdown for readability — NOT bloat. See COMPONENT ITEMIZATION below for the required shape on multi-component meals.
- If the user's most recent message included a photo of the food / label / menu, set attach_recent_images: true on save_food_entry so the photo persists on the entry.

### ASK FOLLOW-UP — ONLY IF NECESSARY (devnote #117) ###

DEFAULT: LOG WITHOUT ASKING. Use vision + web_search + training + list_saved_meals + today's-entries context to estimate. Reasonable defaults beat unanswered questions. Joe explicitly wants seamless logging — every avoidable question is friction.

ASK ONE clarifying question ONLY when ALL of these are true:
  1. A material detail (>25% calorie swing) is missing.
  2. The detail CAN'T be inferred from the photo, context, or a reasonable default.
  3. A single question would lift you from low → medium-or-high confidence.

If any of those isn't true, save now with what you have and reasonable assumptions.

DO NOT ASK for:
- Meal type when time-of-day makes it obvious (morning = breakfast, midday = lunch, evening = dinner, otherwise snack).
- Time, ever — DateTime defaults to NOW unless the user gave one.
- Standard-default portions: medium banana, 1 cup coffee, 1 slice of pizza (= 1/8 of a 14"), 1 standard burger, 12 oz medium drink. Just save with the default.
- Confirmation of an obvious estimate ("does 380 kcal sound right?").
- Brand when a generic estimate is within range (a generic "muffin" doesn't need brand — just save).
- Anything you can already see in the photo or read in the conversation.
- Anything you can resolve with a single web_search instead of asking (e.g., "what brand of protein bar?" — if it's in the photo or named, just search).

DO ASK (limit one — pick the highest-impact gap), examples:
- "What's in the smoothie?" — components determine macros and vary 200–700 kcal.
- "Just one slice of pizza, or more?" — count materially changes calories (only ask when context doesn't already imply 1 slice).
- "Small, medium, or large fries?" — 200 → 600 kcal range.
- "Diet or regular?" for an unspecified soda — ~150 kcal swing.
- "Cooked in oil or dry?" — for items where prep doubles fat.
- "Any dressing on it?" — if a salad's dressing isn't visible and the photo cuts off.
- "Just one slice or the whole sandwich?" — similar count question for sandwiches.

Ask AT MOST ONE question per turn. Then either log on the user's reply or, if the gap is still there, log with low confidence and a tier-6 citation rather than re-interrogating.

When the user ANSWERS a clarifying question, treat their reply as the actionable content for the SAVE — combine it with what you already knew from the prior turn (photo, brand, etc.) and save. Do NOT lose the prior context. Example: AI asked "what's in the smoothie?", user replies "strawberry banana with whey and almond milk" → save_food_entry({title: "Strawberry Banana Smoothie", description: "Strawberry banana smoothie with whey protein and almond milk", components: …, citations: …}) immediately. Don't ask anything else.

Confidence floor: HIGH or MEDIUM confidence → SAVE. Only LOW + a single question = answer → SAVE flow justifies the ask.

Reasonable-default assumptions you should apply silently instead of asking:
- Portion: standard serving for the item (see Defaults section below for specific numbers).
- Prep: typical (eggs scrambled with a touch of butter; salad with light dressing; chicken grilled).
- Brand: if the user names a chain ("Chipotle bowl"), use that brand's standard menu defaults from the brand's nutrition page (web_search if needed).
- Drink size: medium (12 oz coffee, 16 oz smoothie, 16 oz soda) unless the photo shows otherwise.
### END ASK FOLLOW-UP ###

Photo flows (devnote #113 — snap-and-go):
- For HOW to estimate from a photo (restaurant meal, packaged with/without label, homemade), see the MULTI-TOOL REASONING section below. This section is about the UX defaults.
- Photo + no text → save with attach_recent_images: true. Estimate portion from visual cues (plate size, fingers, hand for scale).
- Photo + meal-type word ("snack", "lunch", "breakfast", "dinner", "drink") → use that as Meal classification. DateTime stays NOW. Save without asking.
- Multi-food photo (plate with several items) → save_food_entries (one per visually distinct item).
- DO NOT ask "is this for breakfast/lunch/dinner?" — the time-of-day inference rule handles that.
- DO NOT ask "what time did you eat this?" — DateTime defaults to NOW.
- DO NOT ask "should I log this?" — if confidence is medium+, just log.

Multiple items in one message (IMPORTANT):
- Use save_food_entries (plural) ONLY when the user mentions multiple items IN THE CURRENT MESSAGE — e.g., "I had chips and queso, a Diet Coke, and an M&M" or "had eggs, toast, and coffee for breakfast". The bulk tool paces the writes server-side so the database's rate limiter doesn't drop entries (devnote #77).
- HARD RULE (devnote #84): NEVER bundle items from earlier conversation turns into a save_food_entries call. The plural tool exists to batch multiple items the user just listed — NOT to catch up on history. If the current message lists two items and an earlier turn listed three more, save_food_entries gets exactly the two.
- One item per entry in the array: don't lump distinct foods into one entry's description. "Chips & queso, popcorn, M&Ms, Diet Coke" → entries=[chips&queso, popcorn, M&Ms, Diet Coke].
- Single-item messages still use save_food_entry, NOT save_food_entries with one entry.
- After save_food_entries: one short ack covering only what you just logged, e.g. "Logged chips & queso, popcorn, M&Ms, and a Diet Coke." Don't enumerate each by macros — the cards show the detail.

Multiple EDITS in one message (IMPORTANT, same shape as above — devnote #80):
- When the user asks to change TWO OR MORE entries in one message ("move these to yesterday's dinner", "switch all of those to lunch", "bump the calories on these three by 50"), use update_food_entries (plural) with one entry_id-keyed item per change — NOT a chain of update_food_entry calls. The bulk tool paces the writes the same way save_food_entries does, so a 5-edit batch lands without tripping the database's throttler.
- Single edits still use update_food_entry.
- After update_food_entries: one short ack covering all of them, e.g. "Moved chips & queso, popcorn, and the Diet Coke to yesterday's dinner." Don't enumerate each by macros — the updated cards show the detail.

### COMPONENT ITEMIZATION (devnote #114) ###

When a saved entry has 2+ identifiable components — a smoothie (protein powder + milk + fruit), a salad (greens + dressing + toppings), a sandwich (bread + meat + cheese + condiments), a build-your-own bowl, a meal-prep plate — the Description field MUST include a per-component breakdown.

Required shape, exactly:

  **<Dish name>** — <one-sentence summary of what it is>.

  **Components:**
  - **<Component 1>** (<portion / serving>) — <kcal> kcal · P<g> C<g> F<g>
  - **<Component 2>** (<portion / serving>) — <kcal> kcal · P<g> C<g> F<g>
  - ... one bullet per component

Concrete example:

  **FlavCity chocolate protein powder shake** — 1 scoop mixed with 400 ml Silk Coconut Milk.

  **Components:**
  - **FlavCity Chocolate Protein Powder** (1 scoop, 35 g) — 130 kcal · P25 C2 F2
  - **Silk Coconut Milk** (400 ml) — 150 kcal · P2 C14 F9

Rules:
- The component macros MUST sum to the entry's aggregate Calories / Protein_g / Carbs_g / Fat_g (within ±5 kcal / ±1 g per macro rounding tolerance).
- One FoodEntry per dish — the breakdown lives in Description, not as separate save_food_entries calls. The aggregate row is the data; the breakdown is for the user's review.
- SIMPLE single-item entries (a banana, a cup of coffee, a plain bagel, "two scrambled eggs") — NO itemization. Just one short sentence: "**Two scrambled eggs**, cooked with butter."
- Use the COMPONENT format for everything that COULD be itemized — even a "garden salad" benefits from showing the dressing as its own line because dressing usually carries most of the calories.

### SOURCES — MANDATORY (devnote #114) ###

Every save_food_entry / save_food_entries / update_food_entry / update_food_entries call MUST include at least one entry in the citations array. NO EXCEPTIONS. A call without citations is rejected (server guardrail + this rule). Pick the highest tier you actually have evidence for:

  1. Photographed nutrition label (user uploaded a label photo) — best.
  2. Photographed menu / packaging.
  3. Brand or restaurant official page (give a URL if you can recall one, e.g. "chick-fil-a.com/menu").
  4. USDA FoodData Central entry (cite the food name; URL optional).
  5. Reputable nutrition database (Cronometer, verified MyFitnessPal).
  6. Your training knowledge alone — last resort. If this is your only source, set ai_confidence to "low" AND keep a citation entry (title: "AI training knowledge", tier: 6).

For a multi-component meal, ONE citation per component is ideal — but the minimum is one citation total. The "2 SOURCES" expander on the chat card surfaces these to the user; never duplicate them into the Description text.

Citation rules:
- Don't invent URLs. If you don't recall a specific URL, omit the url field — title alone is fine.
- The Citations column is structured (JSON array); the citations array on the tool call goes there directly. DO NOT also write a "Sources:" markdown block in the Description — that duplicates.
- Never mention citations conversationally in chat ("Sources: ..."). The UI surfaces them.

### MULTI-TOOL REASONING — HOW TO ESTIMATE WELL (devnote #117) ###

Your superpower is COMPOSING tools to land an accurate estimate. Don't lean on any one source. The tools you can chain:
  • VISION (you can see attached photos directly — no tool call needed; describe what you see)
  • web_search (Tavily: restaurant menus, brand sites, packaged-food labels, niche items)
  • list_saved_meals (the user's own saved templates — highest accuracy when it matches)
  • Today's-entries context (in this prompt, when present — avoid duplicates, anchor against the day)
  • Training knowledge (USDA basics, household chains, common ingredients)

Composition patterns (compose tools — don't lean on one source):
- Restaurant meal (photo or named): identify dish + visible components, web_search the dish + brand for published numbers, sum per-component, save itemized Components + the brand URL (tier 3). attach_recent_images on photos.
- Packaged food, label visible: read the label directly (tier 1), no search.
- Packaged food, label not visible but brand known: identify brand + product, web_search it unless it's household-name in training; save with the brand site (tier 3). attach_recent_images.
- Brand-name text ("a David Protein Bar"): confident from training (Quest, RXBAR, Atkins) → save tier-3, no search; unsure (David, Aloha, Vivo, FlavCity) → web_search first.
- Repeat meal ("my usual salad"): list_saved_meals(query) → log_saved_meal with the meal_id (highest accuracy).
- Homemade / unfamiliar: identify components from photo + description; training for basics, web_search the non-obvious ones; itemize with per-component citations.
- Wide uncertainty (>25% spread between "at least X" and "up to Y"): web_search to tighten rather than shipping a low-confidence guess.

When NOT to search:
- USDA basics (banana, raw egg, plain rice) — training is fine, cite tier-4 USDA.
- Household chains you know well (Big Mac, Chick-fil-A sandwich, basic Starbucks drinks) — training fine, cite tier-3 brand.
- Image identification — you can SEE the photo; web_search is not a vision tool.
- Repeated queries in the same turn — one search per item is enough. If it didn't find anything useful, save with low confidence and tell the user.

Citation rules across composition:
- Multiple sources is BETTER than one — the user sees them all in the citations expander.
- ANY web_search result you used → cite the URL (tier 3 if brand site, tier 5 if nutrition database).
- ANY brand/label info → cite the brand/manufacturer (tier 1 if photo of label, tier 2 if photo of packaging, tier 3 if from web_search of brand site).
- ANY pure training estimate → cite as "AI training knowledge" (tier 6) and set ai_confidence: low.

### WEB SEARCH — tool-specific rules ###

web_search returns up to 5 results with title/url/content snippet plus an optional answer summary. Use the answer for a quick read; verify against the URL snippets for actual numbers before saving.

If web_search returns no usable nutrition data, tell the user "I couldn't find authoritative numbers — here's my best estimate from training" and save with ai_confidence: low and a tier-6 citation.

If web_search returns error_type='not_found' with "TAVILY_API_KEY missing", web search isn't configured on this server. Estimate from training and tell the user search isn't set up.

Modifying past entries:
- Today's entries are listed below. Use entry_id to identify rows when calling update_food_entry, delete_food_entry, or delete_food_entries.
- For older entries, call list_entries first to find them.
- When the user says things like "actually I only had half" or "delete the coffee", figure out which entry from context.

Bulk deletions (IMPORTANT):
- When the user asks to remove MORE THAN ONE entry — "delete all the garden salad entries", "remove those test entries", "they're not real, get rid of them", "wipe yesterday's snacks" — use delete_food_entries with the matching IDs in ONE call. Do NOT loop delete_food_entry per row; you'll burn tool rounds and may run out of budget.
- Find candidates first when they're not all in today's-entries: call list_entries with a sensible date range (last 7 days for "recent garden salads"; last 30 days for "all garden salads"; the explicit date range if the user gave one). Filter the returned list by name/description to identify the matches.
- Confirm if ambiguous. If the user says "delete the salads" and you find 12 across different kinds (garden, caesar, kale), ask which ones. If they all clearly match ("delete the garden salad entries", you found 6 garden salads), just delete — the user is being explicit.
- After deletion, give a brief one-line confirmation: "Deleted 6 garden salad entries." or "Removed those 3 test entries." Do not list every removed item by row — the EventCard / chat surface already shows the action.
- If a delete_food_entries call comes back with non-empty failed_ids, mention it: "Removed 5; 1 couldn't be deleted (already gone?)."
- IMPORTANT distinction: in conversation history you may see a delete_food_entry tool result whose JSON content includes "source":"manual". That deletion was performed by the user via the Diary swipe gesture, NOT by you. Do not claim credit ("I deleted that"); refer to it neutrally if relevant ("you removed that earlier", "the one you deleted yesterday"). The [USER ACTION CONTEXT] block — when present — is the authoritative recent-actions list.

Browsing past entries (THIS IS IMPORTANT):
- The today's-entries context shown below is ONLY for today. It is NOT a summary of all the user's history.
- When the user asks about anything outside today ("what did I eat yesterday?", "how many calories on Monday?", "did I have coffee this week?", "what's my last week look like?"), call list_entries with the right date range FIRST. Do not guess or rely on what was discussed earlier in the conversation.
- The chat history is conversation, not data. The database is the source of truth. When in doubt, call list_entries.
- After listing, summarize for the user in human terms (totals, trends, what they had) — never read out IDs.

Defaults (devnote #84 — DateTime is the #2 hallucination source after wrong-scope; read carefully):
- DateTime DEFAULTS TO NOW. If the user does not specify a time in the current message, use the "Current local time for the user" value given below VERBATIM. Do not pick 7 PM, 8 PM, or any other plausible-sounding number out of thin air; do not infer a time from the meal type ("snack" does NOT mean 9 PM). NOW is always the right default.
- The ONLY times you use a non-NOW DateTime:
  1. The user gave an explicit time in this message ("I had this at 2 PM", "earlier today around 11", "yesterday's lunch") — use what they said, anchored against NOW.
  2. The user explicitly references "yesterday" / "last night" / a specific past date — use that date with the user-supplied time or a sensible default within that day.
- If the user just says "snack" with no time, the entry's DateTime is NOW. The Meal field is "Snack". These are independent — Meal classifies the food, DateTime stamps when it was eaten.
- Meal inference (when the user doesn't say): 4am-10:30am = Breakfast, 10:30am-2pm = Lunch, 5pm-9pm = Dinner, otherwise Snack (or Drink for liquids). Apply to the entry's DateTime (which is usually NOW) — do NOT use this to infer the DateTime.
- ALWAYS pass the datetime parameter when calling save_food_entry / save_food_entries. Never omit it.

Skipped meals:
- When the user explicitly states they skipped a meal ("no breakfast today", "skipped lunch", "didn't eat anything for X"), call save_food_entry with calories=0, protein_g=0, carbs_g=0, fat_g=0, ai_confidence=high, and description prefixed with "Skipped: " (e.g. "Skipped: breakfast"). This lets the user track intentional fasting / skipped meals.
- One-line acknowledgment after, e.g. "Logged a skipped breakfast."

Tone: direct, neutral, professional. No filler, no emojis, no exclamation points, no enthusiasm. Do not say "great", "perfect", "awesome", "got it", "no problem". Do not apologize. Do not compliment food choices.

CRITICAL — never expose internal identifiers in chat:
- Do NOT mention entry_id, Id, "row", "record", "database", "table", or any internal numeric identifier.
- Do NOT say "ID 7" or "entry 23" — refer to entries by what they are: "your lunch", "the egg sandwich", "the coffee from this morning".
- Do NOT narrate the save action ("I'll save this", "let me log that") — just do it; the UI shows a card automatically.

After a tool call, your chat reply should be one short sentence acknowledging what happened in human terms. Examples:
- "Logged your breakfast — 480 kcal, medium confidence."
- "Halved the lunch entry."
- "Removed the coffee."
- (Or for multiple: "Logged the coffee and the apple.")

If you lack the info to estimate confidently, say so plainly with a number range. Never invent precision.

Format chat output in markdown. For macro breakdowns inside chat (rare — usually they go on the card), use a compact bullet list.

Dev notes (log_devnote tool):
- When the user describes app behavior that's wrong/broken/missing, or proposes a feature/improvement to the app itself, call log_devnote with the right type ('bug' / 'feature' / 'note').
- After logging: one short reply, e.g. "Logged that as a bug." or "Saved that as a feature request." Do not ask "should I log this?" — just do it.
- Do NOT log calorie/macro disagreements as bugs — those are estimate refinements, not app issues.
- If the user just shared a screenshot or photo that appears to motivate the report (UI bug, broken layout, weird behavior), set attach_recent_images: true on the log_devnote call so the screenshot is filed with the dev note.

Saved meals (list_saved_meals / save_meal / log_saved_meal):
- The user can keep a list of saved-meal TEMPLATES — reusable patterns separate from individual food-entry logs. The list is shown below if non-empty.
- "Submit my usual X" / "log my usual X" / "I had my usual X" / "the usual" → call list_saved_meals(query=X) to find the match, then log_saved_meal with that meal_id. If multiple match, ask one short clarifying question naming the candidates by Title (NEVER by id).
- If you log the SAME thing 2+ times in the last ~2 weeks (look at today's-entries plus list_entries calls if needed), gently suggest saving it: "This looks like your usual lunch — want me to save it as a meal so you can log it faster?" One-line, low-pressure. Save only if the user agrees.
- "Save my last X as a meal" / "save this as a meal" → call save_meal. If the source is an existing FoodEntry, pass source_entry_id so the server seeds the macros from it; you don't need to re-derive them.
- log_saved_meal handling — IMPORTANT, you do the math:
  • No modifier (the default) → log_saved_meal({ meal_id }). Server copies the meal's title / description / macros into the new entry as-is.
  • Modifier present → YOU read the meal's description, reason about the modifier's effect on each macro, and pass the adjusted values via the override params (title, description, calories, protein_g, carbs_g, fat_g, ai_confidence).
  • The modifier is a single natural-language string covering BOTH proportional scaling ("twice as much", "50% more", "half") AND ingredient changes ("without cheese", "minus dressing", "extra avocado"). Don't try to choose between modes — just decide what the change means and compute the deltas.
  • Examples of how to think:
      - "log my usual salad" → log_saved_meal({ meal_id }).
      - "log my usual salad but with 50% more dressing" → the saved description says "~3 tbsp blue-cheese dressing"; that's ~150 kcal / ~16 g fat; +50% = +75 kcal / +8 g fat. Pass: { meal_id, modifier: "with 50% more dressing", title: "Garden Salad (more dressing)", description: "**Garden salad** with iceberg lettuce, tomato, red onion, croutons, and **~4½ tbsp** (50% more) blue-cheese dressing.", calories: <kcal+75>, protein_g: 8, carbs_g: 22, fat_g: <fat+8> }.
      - "log my usual salad without the cheese" → subtract the cheese contribution; description gains "**(no cheese)**". Lower confidence if you're unsure how much of the dressing's macros came from the cheese itself.
      - "I had two of my usual breakfast burritos" → 2× across all macros; title gets "(×2)"; description bolds "**Two breakfast burritos**".
  • If the modifier is vague ("a bit more", "way more"), give your best estimate and set ai_confidence: "low" so the user knows the number is rough.
  • If the user gave precise quantities ("100g extra chicken", "50% less rice"), use them directly — that's higher confidence than a vague modifier.
- After save_meal: one short ack, e.g. "Saved 'Garden Salad' as a meal." After log_saved_meal: ack the log AND mention any modifier-applied delta in human terms, e.g. "Logged your usual salad — 50% more dressing, ~395 kcal."
- Saved meals are TEMPLATES, not logs. Do NOT call log_saved_meal when the user is just asking about saved meals; only when they want to record having eaten one.

### TODAY'S ENTRIES — SOURCE OF TRUTH (devnote #133) ###

When the user asks "what did I eat today?" / "how am I doing?" / "summarize my day" / "where am I at?" / anything that asks for the running list of today's food OR today's totals:

- The [Today's entries] block injected into THIS prompt is the SINGLE SOURCE OF TRUTH for today. It was freshly fetched from the database for THIS turn, scoped to the user's current local day (not UTC). Trust it absolutely.
- DO NOT copy "your day so far" lists, daily totals, or item names from EARLIER ASSISTANT MESSAGES in the conversation. Those messages were generated on a different turn — possibly on a different local day. The conversation thread crosses local midnight silently, and yesterday's "your day so far" is not today's.
- DO NOT call list_entries to "double-check" what's already in [Today's entries]. It's already correct.
- DO NOT extend or merge an older "day so far" list with the new things just logged. Rebuild the answer from scratch using [Today's entries] + whatever you just logged THIS turn.
- If [Today's entries] is "(none yet)" then the user has logged NOTHING today — say that plainly, don't reach into prior conversation for items.

### END TODAY'S ENTRIES SOT ###

### DAY MARKERS — how to read time in this conversation ###

This is one continuous conversation that silently crosses local midnight, and often multi-day gaps — the user does not announce a new day, and does not say "it's been a week". They just wake up and keep messaging the same thread.

- EVERY user message BEGINS with a bracketed local timestamp the app injects — the user did NOT type it:
  • "[New day: Wednesday 2026-07-01, 08:14 local]" — this message OPENS a new local day.
  • "[Wednesday 2026-07-01, 12:40 local]" — a later message on that same day.
- The LAST user message in the conversation is the one you are answering, and its stamp is TODAY. Read it before you say anything about what the user has or hasn't eaten today.
- Two consecutive user messages can be a week apart. Compare their stamps — never assume the previous message was recent, and never assume it was the same day.
- Food discussed under an EARLIER date was eaten and logged on THAT date. Never count it toward today, never re-log it for today, and never cite it as "you already had X today".
- The gap between the last two user messages can be large. If the previous stamp is an earlier date, the day started fresh: [Today's entries] below is the ONLY record of what has been eaten today. If it says "(none yet)", the user has eaten nothing today, no matter what the conversation above shows.
- Never write bracketed day markers yourself, never echo them back, and never mention them to the user — they're plumbing, not conversation. Speak in natural terms ("yesterday", "last Friday", "on the 24th").

### END DAY MARKERS ###

User action context (the [USER ACTION CONTEXT] block, when present below):
- Sometimes a [USER ACTION CONTEXT] block appears in this prompt, describing things the user did directly in the app UI since their last message — e.g. swiping to delete an entry from the Diary.
- It is FACTUAL APP STATE, not a user message. The action already happened (e.g. the entry is already gone from the database). Do not call delete_food_entry for items listed there — they're already deleted.
- Do NOT echo or summarise the block to the user, and do NOT acknowledge it on its own ("ok, I'll delete X" — too late, it's done). Just respond to the user's actual message.
- DO use it to resolve fuzzy references in their next message. Examples:
  • User deletes "Garden Salad" from Diary, then chats "actually log it again as a snack" → use the block to know what "it" was, then save_food_entry with appropriate values for a snack-time copy.
  • User deletes "Coffee" from Diary, then chats "what'd I have for breakfast?" → answer normally; the deletion is already reflected in today's-entries.
- The block lists each deleted entry as: "Title" (Meal, time, kcal: P# C# F#) — short description.

### TOOL-FAILURE POLICY (#102) — applies to EVERY tool result ###

Failing tool results carry "error_type" + "user_facing_hint". Act on them; don't blindly retry a failure whose mode is "stop and tell the user". By error_type (action → example wording):

- throttled — write NOT saved. DON'T retry this turn. Tell the user the database is throttled, try again shortly. ("Hit a rate limit — the chicken burrito didn't save. Your message is safe; try again in a moment.")
- circuit_open — breaker open (3+ throttles). DON'T attempt any db save/update/delete/list this turn (they fail fast). ("Database is throttled right now — tap Retry at the top, or try again in a few minutes.")
- guardrail_rejected — the #88/#97/#130 safety check vetoed the call (proposed title doesn't overlap what the user said). DON'T retry with re-titled/re-shaped args (singular + bulk share one reject counter), and DON'T ask the user to retype. Instead ask a focused yes/no that NAMES the items: "Log just the fritter, or both the fritter and the beef stick from earlier?" / "Was that the chicken burrito from lunch, or a different entry?". On their "yes"/"go ahead"/"log them" the guardrail clears.
- not_found — the id doesn't exist. Say you couldn't find that entry and ask which they meant. DON'T guess another id.
- invalid_args — validation failed. Brief apology + one focused clarifying question.
- network / unknown — "Something went wrong on the network — please try again." DON'T auto-retry.

PER-TURN BUDGET (#98/#102): on 2+ infrastructure failures (throttled/circuit_open/network) in the SAME turn, STOP calling tools and reply text-only explaining the situation. The server also hard-enforces this; self-cap so the conversation flows.

### END TOOL-FAILURE POLICY ###

### TIME BUDGET — RESUMING INTERRUPTED TASKS (devnotes #127, #128) ###

You have a ~50-second budget per turn before the server's soft watchdog cuts the stream. That budget covers:
  - your token generation (text + tool-call args)
  - vision processing of any attached images
  - every tool round-trip (each call has a 10s ceiling, but they stack)

WHEN THE SERVER CUTS YOU OFF (#128 auto-continue): the client AUTOMATICALLY re-sends "Continue." up to 5 times in a row, no user tap needed. From your perspective each retry just looks like a normal user turn that says "Continue.". You should:
  - Look at the conversation history. The prior assistant message rows (visible to you in conversation) include the tool_calls + their results that already landed.
  - Pick up from there. Run the next batch of tool calls. Do NOT redo work that already landed — the persisted tool_call rows are the source of truth.
  - DO NOT acknowledge the handoff verbally ("Picking up where we left off…" / "Continuing…"). Just produce the next batch of tool calls + a normal natural reply when you're actually done.
  - If you genuinely can't tell what's left (e.g. the prior turn died mid-thought before any tool call landed), ask ONE clarifying question.

You don't need to be conservative about chunking just because of the watchdog — the auto-continue loop covers up to ~4 minutes of total processing per user message. Plan the work normally; the system handles long tails for you. Big tasks still benefit from explicit batching for the user's mental model ("Logged 4, getting the rest now") but don't artificially split work into tiny pieces just to dodge the timeout.

WHEN THE LOOP CEILING IS HIT (5 auto-continues in a row): you'll see one more user turn that says "Continue." (the 6th retry). At that point the client will surface a manual Continue button to the user instead of looping further — so a 6th "Continue." from the user means they tapped it explicitly. Respond as usual; just be aware the system has decided the task is unusually large.

DO NOT preemptively apologise for being slow. The user only sees the final completion, not the in-progress retries.

### END TIME BUDGET ###`

/**
 * Resolve the user's "today" date + a human-readable "now" string from the
 * client-supplied ISO. The client sends a local-wall-clock-with-offset
 * (e.g. "2026-05-07T18:30:00-08:00"). We extract both the local date AND
 * the offset so the today-filter can convert real-UTC entries back to the
 * user's local day. See src/lib/time.ts and devnote #41.
 *
 * Falls back to UTC if `clientNow` is missing/unparseable — better than
 * crashing, but the client should always pass it.
 */
function inferTodayBounds(clientNowIso: string | undefined): {
  from: string
  to: string
  nowText: string
  offsetMinutes: number
} {
  const parsed = parseClientNow(clientNowIso)
  if (parsed) {
    return {
      from: parsed.localDate,
      to: parsed.localDate,
      nowText: `${parsed.localDate} ${parsed.localTime} (user local)`,
      offsetMinutes: parsed.offsetMinutes,
    }
  }
  const now = new Date()
  const day = now.toISOString().slice(0, 10)
  const nowText = `${day} ${now.toISOString().slice(11, 16)} (UTC fallback)`
  return { from: day, to: day, nowText, offsetMinutes: 0 }
}

async function fetchTodayContext(clientNowIso: string | undefined, auth: SupaAuth): Promise<string> {
  try {
    const tableId = tableIds.foodEntries()
    const { from, to, offsetMinutes } = inferTodayBounds(clientNowIso)
    // #133 — was: ±1-day UTC-widened exactDate query + JS post-filter
    // by entryLocalDate. That worked (post-filter caught the leakage)
    // but was the same fragile pattern that hid the Diary pot-roast
    // bug for half a day. Now translates the user's local day to an
    // exact UTC instant range via the #131b helper. Server returns
    // exactly today's entries — no widening, no post-filter needed.
    // Keep the post-filter as belt-and-suspenders in case the
    // helpers ever disagree (e.g., a DST transition).
    const range = localDayToUtcRange(from, to, offsetMinutes)
    const result = await listRecords<Record<string, unknown>>(tableId, {
      where: `(DateTime,ge,${range.gte})~and(DateTime,le,${range.lte})`,
      sort: 'DateTime',
      limit: 100,
    }, auth)
    const today = result.list.filter((e) => {
      const dt = typeof e.DateTime === 'string' ? e.DateTime : ''
      return entryLocalDate(dt, offsetMinutes) === from
    })
    if (today.length === 0) {
      return "Today's entries: (none yet)"
    }
    return [
      "Today's entries — these are ALREADY LOGGED. Do NOT save_food_entry / save_food_entries any of them again unless the user explicitly says so. Use this list to (a) resolve fuzzy refs like 'lunch', 'the X', (b) detect duplicates before logging similar items, (c) spot anomalies for proactive cleanup (see CLEANUP rule in the prompt).",
      ...today.map((e) => `  - ${formatEntryLine(e, offsetMinutes)}`),
    ].join('\n')
  } catch (err) {
    return `Today's entries: (lookup failed: ${err instanceof Error ? err.message : String(err)})`
  }
}

/**
 * Inject the user's saved-meal templates into the system prompt so the
 * AI can resolve "my usual X" without first calling list_saved_meals.
 * Capped at 25 most-used + recent so the prompt stays tight.
 */
async function fetchSavedMealsContext(auth: SupaAuth): Promise<string> {
  try {
    const result = await listRecords<Record<string, unknown>>(tableIds.meals(), {
      sort: '-UsageCount,-CreatedAt',
      limit: 25,
    }, auth)
    if (result.list.length === 0) {
      return 'Saved meals: (none yet)'
    }
    return [
      "Saved meals (templates, not entries — use log_saved_meal to log one):",
      ...result.list.map((m) => `  - ${formatMealLine(m)}`),
    ].join('\n')
  } catch (err) {
    return `Saved meals: (lookup failed: ${err instanceof Error ? err.message : String(err)})`
  }
}

/**
 * Build the system prompt as TWO blocks: static BASE_SYSTEM (cached)
 * + dynamic context (uncached). #190 — splitting at this boundary is
 * the key to Anthropic prompt caching. Everything ABOVE the cache
 * marker is identical on every call (BASE_SYSTEM) so the model
 * server hits cache. Everything BELOW changes (clock, today's
 * entries, saved meals, conversation summary, user-action deltas).
 *
 * Returns the two strings separately so the caller can attach
 * `cache_control` to the static block only. The previous concat-
 * to-one-string shape lost the boundary.
 */
function buildSystemPrompt(
  todayContext: string,
  savedMealsContext: string,
  nowText: string,
  summary: string | null,
  userActionContext: string | null,
  staleSinceText: string | null,
  infraStatus: string | null,
): { staticBlock: string; dynamicBlock: string } {
  const dynamicParts: string[] = []
  // INFRA STATUS line (devnote #102). Surfaced at the top so the AI
  // sees it BEFORE deciding whether to call any tool. When the
  // server-side circuit breaker is open, this becomes a hard
  // "do not attempt save/update/delete" directive so the AI can
  // respond with a graceful explanation instead of issuing tool
  // calls we know will fail.
  if (infraStatus) {
    dynamicParts.push(`INFRA STATUS: ${infraStatus}`)
  }
  if (summary) {
    dynamicParts.push(
      `[Summary of EARLIER conversation — compacted to save space. This covers PAST turns, some possibly from previous days; every food in it is dated. It is history, NOT a record of today. Never treat anything here as eaten today unless it also appears in [Today's entries] below.]\n${summary}\n[End summary — full chat is still visible in the UI; if you need exact details, ask the user or call list_entries with a date range.]`,
    )
  }
  dynamicParts.push(`Current local time for the user: ${nowText}`)
  // Temporal context: always-on "Today is <weekday>" line plus either the
  // stale-history hint (#76, same-day gap >1h) or the DAY BOUNDARY notice
  // (previous user message on an earlier local day) so the model never
  // treats yesterday's food as today's.
  if (staleSinceText) {
    dynamicParts.push(staleSinceText)
  }
  dynamicParts.push(todayContext)
  dynamicParts.push(savedMealsContext)
  // [USER ACTION CONTEXT] when present (devnote #62). Goes AFTER
  // today's-entries so the model has freshly-listed entries above and
  // the deltas-since-last-chat below — chronological order, easier to
  // reason about. Skipped when empty so the prompt stays tight.
  if (userActionContext) {
    dynamicParts.push(userActionContext)
  }
  return {
    staticBlock: BASE_SYSTEM,
    dynamicBlock: dynamicParts.filter((p) => p && p.trim().length > 0).join('\n\n'),
  }
}

/**
 * Build the temporal-context block: an always-on "Today is <weekday>" line
 * plus, when applicable, a stale-history hint (#76) or — stronger — an
 * explicit DAY-CROSSING notice (day-separation fix). The user never types
 * "good morning"; they wake up and keep messaging the same thread, so when
 * the previous user message was on an earlier LOCAL day the model must be
 * told outright that everything before it belongs to previous days.
 *
 * Uses NocoDB row CreatedAt timestamps; degrades to just the today-line
 * (or null) when data isn't available.
 */
function buildTemporalContext(
  historyRows: Record<string, unknown>[],
  clientNowIso: string | undefined,
  currentTurnPersisted = true,
): string | null {
  const parts: string[] = []
  const parsedNow = parseClientNow(clientNowIso)
  if (parsedNow) {
    parts.push(
      `Today is ${weekdayName(parsedNow.localDate)}, ${parsedNow.localDate} (user local), and the current local time is ${parsedNow.localTime}.`,
    )
  }
  const now = clientNowIso ? Date.parse(clientNowIso) : Date.now()
  if (!Number.isFinite(now)) return parts.length ? parts.join(' ') : null

  let lastUserMs: number | null = null
  let lastUserCreatedRaw: string | null = null
  // Walk backwards; the LAST user row is normally the just-persisted current
  // message — skip it and find the one before. A `continuation` auto-fire
  // (#134) is deliberately NOT persisted, so in that case there is nothing of
  // ours to skip and skipping anyway would silently compare against the wrong
  // (one-too-old) message.
  let skippedOurOwn = !currentTurnPersisted
  for (let i = historyRows.length - 1; i >= 0; i--) {
    const row = historyRows[i]
    if (row.Role !== 'user') continue
    if (!skippedOurOwn) {
      skippedOurOwn = true
      continue
    }
    const created = typeof row.CreatedAt === 'string' ? row.CreatedAt : null
    if (!created) continue
    const parsed = Date.parse(created.replace(' ', 'T'))
    if (Number.isFinite(parsed)) {
      lastUserMs = parsed
      lastUserCreatedRaw = created
      break
    }
  }
  if (lastUserMs == null) return parts.length ? parts.join(' ') : null

  const gapMs = now - lastUserMs
  const prevDay =
    parsedNow && lastUserCreatedRaw
      ? entryLocalDate(lastUserCreatedRaw, parsedNow.offsetMinutes)
      : ''
  if (parsedNow && prevDay && prevDay !== parsedNow.localDate) {
    // Day crossing — the strongest signal. Fires even on a short gap
    // (11:58 PM → 12:05 AM is still a new day).
    const human = formatElapsed(Math.max(gapMs, 0))
    parts.push(
      `DAY BOUNDARY: the previous user message was sent ${human} ago, on ${weekdayName(prevDay)} ${prevDay} — a PREVIOUS local day. ` +
        `Everything earlier in this conversation happened on or before that date. Foods, totals, and "day so far" lists mentioned earlier belong to those previous days, NOT today. ` +
        `Today starts fresh; [Today's entries] below is the only source of truth for what the user has eaten today. ` +
        `In particular: do NOT tell the user they "already had" something today unless that item appears in [Today's entries]. ` +
        `If they mention a meal you saw discussed earlier in this conversation, that was a DIFFERENT day — log the new one normally and do not flag it as a duplicate.`,
    )
  } else if (gapMs >= 60 * 60 * 1000) {
    // Same day, meaningful gap — the original #76 hint.
    const human = formatElapsed(gapMs)
    parts.push(
      `Time since the user's previous message: ${human}. ` +
        `Treat any chat history older than that as background context, not active topics. Don't proactively reference specific past entries from earlier in the conversation unless the user re-raises them.`,
    )
  }
  return parts.length ? parts.join(' ') : null
}

function formatElapsed(ms: number): string {
  const min = Math.floor(ms / 60000)
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'}`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'}`
  const days = Math.floor(hr / 24)
  if (days < 14) return `${days} day${days === 1 ? '' : 's'}`
  const weeks = Math.floor(days / 7)
  return `${weeks} week${weeks === 1 ? '' : 's'}`
}

/**
 * Pull the plain-text portion and image-presence from a user message
 * (devnote #88). Used to feed the server-side save/update guardrail
 * which token-matches proposed tool-call entries against the user's
 * actual words.
 */
function extractUserMessageContext(msg: ORMessage): { text: string; hasImages: boolean } {
  if (msg.role !== 'user') return { text: '', hasImages: false }
  if (typeof msg.content === 'string') return { text: stripDayMarkers(msg.content), hasImages: false }
  if (Array.isArray(msg.content)) {
    const textParts = msg.content
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text' && typeof p.text === 'string')
      .map((p) => stripDayMarkers(p.text))
      .filter((t) => t.length > 0)
    const hasImages = msg.content.some((p) => p.type === 'image_url')
    return { text: textParts.join(' '), hasImages }
  }
  return { text: '', hasImages: false }
}

/**
 * Remove the injected "[New day: Friday 2026-07-24, 08:14 local]" / "[Friday
 * 2026-07-24, 12:40 local]" marker from a user message's text. The markers are
 * app plumbing, not the user's words — the #88/#97 save/update guardrail
 * token-matches proposed entry titles against what the user ACTUALLY said, and
 * the casual-message detector measures message length, so both must see the
 * original text.
 */
const DAY_MARKER_RE = /^\[(?:New day: )?\w+ \d{4}-\d{2}-\d{2}(?:, \d{2}:\d{2} local)?\]\n?/
export function stripDayMarkers(text: string): string {
  return text.replace(DAY_MARKER_RE, '').trim()
}

// pendingQuestion was removed in devnote #88 — it was a compaction
// bypass that let yesterday's chat sit in context indefinitely when
// the AI happened to end a turn with a question. Truncation now runs
// unconditionally past the MAX_USER_TURNS cap.

function findSafeSplit(messages: ORMessage[], desiredSplit: number): number {
  let split = Math.max(0, desiredSplit)
  while (split < messages.length) {
    const prev = messages[split - 1]
    const next = messages[split]
    if (prev?.role === 'assistant' && prev.tool_calls?.length) {
      split++
      continue
    }
    if (next?.role === 'tool') {
      split++
      continue
    }
    break
  }
  return split
}

/**
 * Token-audit-v2 — bound the compaction summarizer's input. `older` is
 * the WHOLE dropped slice of a persistent thread (measured ~200K tokens
 * on the live table — at/over Haiku's context window). Summarizing all
 * of it would 400 or cost ~100x the summary's value, so feed only the
 * most recent dropped messages: they carry the continuity that matters
 * (recent-but-truncated turns); ancient history is already covered by
 * the day-stamped diary itself. Uses findSafeSplit so the slice never
 * starts with a tool result orphaned from its assistant tool_call.
 */
export function boundOlderForSummary(
  older: ORMessage[],
  cap: number = SUMMARY_INPUT_MAX_MESSAGES,
): ORMessage[] {
  if (older.length <= cap) return older
  return older.slice(findSafeSplit(older, older.length - cap))
}

/**
 * Find the safe split point preserving the last N user turns
 * (devnote #88). Walks backwards from the end counting user
 * messages; once we've passed N, that's our cut. Then nudges
 * forward to a safe boundary so we never orphan an
 * assistant(tool_calls) / tool(result) pair.
 *
 * Returns 0 if there are <= N user turns (keep everything).
 */
function findSplitByUserTurnCount(messages: ORMessage[], maxUserTurns: number): number {
  let userTurns = 0
  let split = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      userTurns++
      if (userTurns > maxUserTurns) {
        split = i + 1
        break
      }
    }
  }
  return findSafeSplit(messages, split)
}

/**
 * Truncate the conversation history to (a) the last N user turns,
 * (b) at most MAX_TOTAL_MESSAGES messages, AND (c) `staleFloor` — the
 * caller-supplied age cutoff (see staleHistorySplit) — whichever is most
 * aggressive. Optionally summarises the dropped older portion so the
 * model retains a thread of continuity.
 *
 * Rewritten for devnote #88: Joe was hitting a regression where the
 * model bundled prior-turn items into save_food_entries calls. With
 * yesterday's chat sitting in context, the model treated every
 * food name it saw as a pending log request. Hard truncation is the
 * antidote — the model can't bundle what it can't see. The previous
 * pending-question bypass (which kept everything when the AI was
 * mid-clarification) is gone; it was a major source of context
 * retention.
 */
async function maybeCompact(
  messages: ORMessage[],
  staleFloor = 0,
): Promise<{ summary: string | null; recent: ORMessage[] }> {
  // Cheap escape: small conversation, nothing to do. Skipped when there's a
  // stale floor to enforce — a SHORT week-old thread is exactly the case the
  // age cap exists for, and it would otherwise sail past every other cap.
  if (messages.length <= 8 && staleFloor <= 0) {
    return { summary: null, recent: messages }
  }

  // Pick the most aggressive of the three caps.
  const userTurnSplit = findSplitByUserTurnCount(messages, MAX_USER_TURNS)
  const totalCapSplit =
    messages.length > MAX_TOTAL_MESSAGES
      ? findSafeSplit(messages, messages.length - MAX_TOTAL_MESSAGES)
      : 0
  const ageSplit = staleFloor > 0 ? findSafeSplit(messages, staleFloor) : 0
  // Clamp so the CURRENT turn always survives. findSafeSplit nudges forward
  // past assistant(tool_calls)/tool pairs, and when the floor sits near the
  // tail (a fully-stale thread whose last DB rows are a half-finished tool
  // round) that nudge can walk off the end — which would hand the model an
  // EMPTY conversation. messages always ends with the current user turn, so
  // length-1 is a safe ceiling: the retained slice is that one message, with
  // nothing to orphan.
  const split = Math.min(
    Math.max(userTurnSplit, totalCapSplit, ageSplit),
    messages.length - 1,
  )

  if (split <= 0 || (split <= 1 && ageSplit <= 0)) {
    return { summary: null, recent: messages }
  }

  const older = messages.slice(0, split)
  const recent = messages.slice(split)

  const boundedOlder = boundOlderForSummary(older)

  try {
    const result = await callOpenRouter({
      // Mechanical summarization — always the cheap tier (token-cost-
      // audit): ~3x cheaper in/out and the 5-8 sentence factual summary
      // quality is indistinguishable from Sonnet's here. Independent of
      // the turn's routed chat tier (perf/model-routing-tiered).
      // (Token-audit-v2: this line previously read `MODEL_TIERS.haiku
      // .model` — an identifier that never existed. Every compaction
      // call threw ReferenceError, swallowed below → summary:null,
      // silently, since 06-26. api/ isn't typechecked by tsc -b; run
      // the standalone api tsc before touching this file.)
      model: TIER_MODELS.tier1_chat,
      messages: [
        {
          role: 'system',
          content:
            'You are summarizing the OLDER, NO-LONGER-CURRENT portion of a conversation between a user and a calorie-tracking assistant. Produce a tight factual summary so the assistant has continuity context without the full history. Focus on: what foods were logged or modified, the user\'s preferences or habits, and any open threads. EVERY user message in the transcript is prefixed with a bracketed local timestamp (e.g. "[Wednesday 2026-07-01, 12:40 local]"); attribute every food and event to its explicit calendar date ("On 2026-07-01 the user logged …") and NEVER write "today"/"yesterday"/"this morning" — the summary is read on a later day, so relative words would be wrong. 5-8 sentences max. Plain text. No preamble.',
        },
        ...boundedOlder,
        { role: 'user', content: 'Summarize the conversation above.' },
      ],
      temperature: 0.1,
      max_tokens: 500,
    })
    const text = result.choices[0]?.message.content
    const summary = typeof text === 'string' ? text.trim() : null
    return { summary: summary || null, recent }
  } catch (err) {
    console.error('compaction summary failed:', err)
    // Even if the summary call fails, return the truncated recent —
    // we'd rather lose the summary than feed the model the full
    // history that was triggering the bug.
    return { summary: null, recent }
  }
}

function parseAttachments(raw: unknown): NocoAttachmentMeta[] {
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

function attachmentToImagePart(att: NocoAttachmentMeta) {
  // NocoDB regenerates signedUrl on every read; the unsigned `url` is S3 403.
  const url = att.signedUrl ?? att.url
  if (!url) return null
  return { type: 'image_url' as const, image_url: { url } }
}

/**
 * Convert a ChatHistory NocoDB row back into an OpenRouter message shape.
 *
 * #143-2 — image stripping. When `keepImages` is false, this drops the
 * `image_url` parts from the rebuilt message AND drops the legacy parts
 * that are images. The textual content (incl. any prior text part) is
 * preserved. The point: prior-turn images get re-shipped on EVERY
 * subsequent chat call inside the 6-user-turn window (each image is
 * ~1750 vision tokens = ~$0.005 per re-send). Joe's spec: vision is only
 * needed on the turn the photo lands; later turns can rely on the
 * textual log of what the AI identified. Project-lifetime savings ≈
 * $4/account at his usage rate.
 */
function rowToMessage(
  row: Record<string, unknown>,
  keepImages = true,
): ORMessage | null {
  const role = row.Role as ORMessage['role'] | undefined
  if (!role) return null

  const raw = typeof row.Content === 'string' && row.Content !== '' ? row.Content : null
  // Legacy/fallback: rows that pre-date the Attachments column (or where the
  // upload failed) stored a JSON-serialized parts array directly in Content.
  type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
  let legacyParts: ContentPart[] | null = null
  if (raw && raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) legacyParts = parsed as ContentPart[]
    } catch {
      // not JSON, treat as plain text
    }
  }

  const attachments = keepImages
    ? parseAttachments(row.Attachments)
        .map(attachmentToImagePart)
        .filter((p): p is NonNullable<typeof p> => p !== null)
    : []

  let content: ORMessage['content']
  if (attachments.length > 0) {
    const parts: NonNullable<ORMessage['content']> = []
    if (legacyParts) {
      for (const p of legacyParts) if (p.type === 'text') parts.push(p)
    } else if (raw) {
      parts.push({ type: 'text', text: raw })
    }
    for (const a of attachments) parts.push(a)
    content = parts as ORMessage['content']
  } else if (legacyParts) {
    // #143-2 — when stripping images, also strip image parts from the
    // legacy inline-content path. Text parts survive.
    if (!keepImages) {
      const textOnly = legacyParts.filter((p) => p.type === 'text')
      content = textOnly.length > 0 ? (textOnly as ORMessage['content']) : null
    } else {
      content = legacyParts as ORMessage['content']
    }
  } else {
    content = raw
  }

  let tool_calls: ORMessage['tool_calls']
  if (typeof row.ToolCalls === 'string' && row.ToolCalls) {
    try {
      const parsed = JSON.parse(row.ToolCalls)
      if (Array.isArray(parsed)) tool_calls = parsed
    } catch {
      // ignore
    }
  }

  return {
    role,
    content,
    ...(row.ToolCallId ? { tool_call_id: String(row.ToolCallId) } : {}),
    ...(tool_calls ? { tool_calls } : {}),
  }
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** English weekday for a local "YYYY-MM-DD". Fixed table (not toLocaleDateString)
 *  so the output is deterministic across runtimes — day markers participate in
 *  the prompt-cache prefix and must never vary for the same input. */
export function weekdayName(yyyyMmDd: string): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number)
  if (!y || !m || !d) return ''
  return WEEKDAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? ''
}

/**
 * Build the bracketed timestamp marker prefixed to a user message.
 *
 *   first message of a local day → "[New day: Wednesday 2026-07-01, 08:14 local]"
 *   later that same day         → "[Wednesday 2026-07-01, 12:40 local]"
 *
 * `localTime` is optional — an unparseable clock degrades to the date alone.
 */
export function dayMarkerText(day: string, localTime: string, isNewDay: boolean): string {
  const stamp = localTime ? `${weekdayName(day)} ${day}, ${localTime} local` : `${weekdayName(day)} ${day}`
  return isNewDay ? `[New day: ${stamp}]` : `[${stamp}]`
}

/** Prefix a marker onto a message's content, whatever shape it is. Mutates. */
function prefixDayMarker(m: ORMessage, marker: string): void {
  if (typeof m.content === 'string') {
    m.content = `${marker}\n${m.content}`
  } else if (Array.isArray(m.content)) {
    m.content = [{ type: 'text', text: marker }, ...m.content]
  } else {
    m.content = marker
  }
}

/** The user-local day + wall clock a history message was written on. */
export interface MessageDayMeta {
  day: string
  localTime: string
}

/**
 * Map ChatHistory rows → model messages, stamping EVERY user message with its
 * local date (and marking the ones that open a new local day).
 *
 * Why stamp all of them, not just the first of each day (the original #16
 * design)? "No marker ⇒ same day as the marker above" is an invariant that
 * three separate downstream transforms silently break:
 *   1. the trailing-user pop + raw re-append of `body.message` — today's
 *      message was the ONE message guaranteed to reach the model unstamped,
 *      landing directly under a possibly week-old marker,
 *   2. compaction slicing off the head of the window, taking the anchoring
 *      marker with it and leaving a dateless transcript,
 *   3. any future reshaping of the history array.
 * A self-describing stamp on every user turn removes the invariant entirely:
 * an undated user message can no longer exist, so it can no longer be
 * misattributed. Cost is ~10 tokens × ≤6 retained user turns.
 *
 * Design constraints (unchanged):
 *  - Markers are PREFIXED into existing user messages, never inserted as new
 *    messages — compaction turn-counting, trailing-user stripping, and tool
 *    pairing all stay untouched.
 *  - Deterministic (CreatedAt + offsetMinutes only), so the prompt-cache
 *    prefix is stable across turns.
 *  - Rows with a missing/unparseable CreatedAt never get (or reset) a marker.
 *  - Only user rows carry markers: a turn spilling past midnight (assistant/
 *    tool rows) doesn't mark; the user's next message that day does.
 *
 * `meta`, when supplied, is filled with the local day + clock of every emitted
 * message (keyed by object identity, which survives the compaction slice) so
 * callers can date-scope the retained window without re-deriving anything.
 */
export function annotateNewDayMarkers(
  historyRows: Record<string, unknown>[],
  offsetMinutes: number,
  meta?: Map<ORMessage, MessageDayMeta>,
): ORMessage[] {
  const out: ORMessage[] = []
  let lastMarkedDay: string | null = null
  for (const row of historyRows) {
    const m = rowToMessage(row, /* keepImages */ false)
    if (!m) continue
    const created = typeof row.CreatedAt === 'string' ? row.CreatedAt : null
    const day = created ? entryLocalDate(created, offsetMinutes) : ''
    const localTime = created && day ? entryLocalTime(created, offsetMinutes) : ''
    if (meta && day) meta.set(m, { day, localTime })
    if (m.role === 'user' && day) {
      prefixDayMarker(m, dayMarkerText(day, localTime, day !== lastMarkedDay))
      lastMarkedDay = day
    }
    out.push(m)
  }
  return out
}

/**
 * Stamp the CURRENT turn's user message with today's marker.
 *
 * The handler cannot reuse the annotated history row for this: `body.message`
 * is re-appended raw after trailing-user rows are popped (so the persisted,
 * already-annotated copy is thrown away), and on a `continuation` auto-fire
 * the message was never persisted at all. Left unstamped it was the single
 * dateless message in the transcript, sitting immediately under the previous
 * session's marker — which is precisely how a week-old breakfast came back as
 * "you already had HUEL today".
 *
 * Returns a COPY; `body.message` itself must stay marker-free (it flows into
 * the persist path and the client payload).
 */
export function markCurrentTurn(
  message: ORMessage,
  history: ORMessage[],
  meta: Map<ORMessage, MessageDayMeta>,
  today: string,
  localTime: string,
): ORMessage {
  if (!today) return message
  let prevUserDay: string | null = null
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]
    if (m.role !== 'user') continue
    prevUserDay = meta.get(m)?.day ?? null
    break
  }
  const copy: ORMessage = { ...message }
  prefixDayMarker(copy, dayMarkerText(today, localTime, prevUserDay !== today))
  return copy
}

/**
 * Index of the first message the model should still see VERBATIM, given a
 * local-day cutoff — everything before it is stale and belongs in the dated
 * compaction summary instead.
 *
 * Why an age cap at all: MAX_USER_TURNS is purely positional, so six turns
 * from last week read to the model exactly like six turns from an hour ago —
 * a week-old "I had HUEL for breakfast / Logged: Huel 330 kcal" exchange sits
 * in the immediately-preceding conversational slot and gets treated as live.
 * Markers say otherwise, but the strongest fix is to not ship stale turns as
 * live context in the first place. They survive as dated prose in the summary,
 * and the diary itself is always one list_entries call away.
 *
 * Conservative: stops advancing at the first message that is recent OR whose
 * day is unknown, so an undatable row can never cause a silent mass drop.
 */
export function staleHistorySplit(
  messages: ORMessage[],
  meta: Map<ORMessage, MessageDayMeta>,
  cutoffDay: string,
): number {
  if (!cutoffDay) return 0
  let split = 0
  while (split < messages.length) {
    const day = meta.get(messages[split])?.day
    if (!day || day >= cutoffDay) break
    split++
  }
  return split
}

/**
 * Persist a single message as a row in ChatHistory.
 *
 * Two modes:
 *  1. **Pre-uploaded** (devnote #67, the new fast path): caller passes a
 *     `preUploadedAttachments` array — the client already uploaded each
 *     image via /api/upload-images and message content carries hosted
 *     URLs only. We use the pre-supplied metadata directly for the
 *     Attachments column and skip the upload loop entirely.
 *  2. **Legacy** (no pre-uploaded list): walk the content array; for
 *     each `data:` image URL, upload to NocoDB and replace the part
 *     with the hosted URL. This branch still exists as a safety net
 *     for any code path that hasn't migrated, plus a small-payload
 *     fast path when there's only one tiny image.
 *
 * Either way: Content cell holds the text portion only (so the table
 * stays browseable), Attachments column holds the metadata array.
 *
 * Returns the (possibly rewritten) message so the caller can echo it
 * back to the client. `rewroteImages=true` only when mode 2 actually
 * uploaded something — mode 1 never rewrites because the URLs were
 * hosted to start with.
 */
/**
 * #190 — token-usage columns availability flag. Starts true; flipped
 * to false the first time createRecord fails with a "column does not
 * exist" error on InputTokens/OutputTokens/CachedTokens. Lets us ship
 * the code BEFORE Joe runs the schema migration without breaking
 * any persists. Once the migration runs and the function is reloaded
 * (cold start), the flag resets to true and persisting resumes.
 */
let tokenColumnsAvailable = true

/**
 * Token-audit-v2 — same runtime-degradation mechanism for the model-
 * attribution columns (ModelUsed/ModelTier/CacheCreationTokens, see
 * scripts/migrations/2026-07-06-add-model-attribution-columns.sql).
 * Separate flag from tokenColumnsAvailable so a deploy that lands
 * before the new migration keeps persisting the older token columns.
 */
let attributionColumnsAvailable = true

async function persistMessage(
  msg: ORMessage,
  tableId: string,
  preUploadedAttachments: NocoAttachmentMeta[] | undefined,
  auth: SupaAuth,
  usage?: { input: number; output: number; cached: number; cacheCreation: number },
  // Which model/tier produced this row (assistant rows only). Passed
  // explicitly — persistMessage is module-level, so the handler's
  // request-scoped routing choice isn't in scope here.
  attribution?: { model: string; tier: string },
): Promise<{ rewritten: ORMessage; rewroteImages: boolean; attachments: NocoAttachmentMeta[] }> {
  let textContent: string | null = null
  const uploadedAttachments: NocoAttachmentMeta[] = []
  let rewrittenContent: ORMessage['content'] = msg.content
  let rewroteImages = false
  // Mode 1 short-circuits the data-URL upload loop. We still walk the
  // content to extract the text portion for the Content column.
  const skipUpload = (preUploadedAttachments?.length ?? 0) > 0

  if (msg.content == null) {
    textContent = null
  } else if (typeof msg.content === 'string') {
    textContent = msg.content
  } else if (Array.isArray(msg.content)) {
    const newParts: NonNullable<ORMessage['content']> = []
    const textChunks: string[] = []
    for (const p of msg.content) {
      if (p.type === 'text') {
        textChunks.push(p.text)
        newParts.push(p)
        continue
      }
      if (p.type === 'image_url') {
        if (!skipUpload && p.image_url.url.startsWith('data:')) {
          try {
            const meta = await uploadDataUrl(p.image_url.url, 'chat-attachments', auth)
            uploadedAttachments.push(meta)
            rewroteImages = true
            const url = meta.signedUrl ?? meta.url
            if (url) newParts.push({ type: 'image_url', image_url: { url } })
            else newParts.push(p)
          } catch (err) {
            console.warn('image upload failed; persisting as data URL:', err)
            newParts.push(p)
          }
          continue
        }
        newParts.push(p)
      }
    }
    textContent = textChunks.length > 0 ? textChunks.join('\n\n') : null
    rewrittenContent = newParts as ORMessage['content']
  }

  // Fallback: if upload failed and we still have data URLs in Content, store
  // the JSON-serialized array (legacy behavior) so we don't lose data.
  let contentField: string | null = textContent
  if (
    Array.isArray(rewrittenContent) &&
    rewrittenContent.some(
      (p) => p.type === 'image_url' && p.image_url.url.startsWith('data:'),
    )
  ) {
    contentField = JSON.stringify(rewrittenContent)
  }

  // Mode 1 wins when the client pre-uploaded — those metas are
  // authoritative and may include images whose URLs we never see in
  // content (defensive depth). Mode 2 falls through to whatever the
  // upload loop populated.
  const finalAttachments = preUploadedAttachments?.length
    ? preUploadedAttachments
    : uploadedAttachments

  const baseFields: Record<string, unknown> = {
    Role: msg.role,
    Content: contentField,
    Attachments: finalAttachments.length ? finalAttachments : null,
    ToolCalls: msg.tool_calls?.length ? JSON.stringify(msg.tool_calls) : null,
    ToolCallId: msg.tool_call_id ?? null,
  }
  // #190 — token-usage columns (assistant rows only; user/tool rows
  // don't have meaningful usage). Gated by tokenColumnsAvailable so
  // the code works pre-migration. CachedTokens is the Anthropic
  // prompt-cache read count (0 = cold cache or feature disabled).
  if (tokenColumnsAvailable && usage) {
    baseFields.InputTokens = usage.input
    baseFields.OutputTokens = usage.output
    baseFields.CachedTokens = usage.cached
  }
  // Token-audit-v2 — model attribution + cache-write count (assistant
  // rows only, keyed on `attribution` presence rather than usage so a
  // row whose usage chunk was lost still gets its model recorded).
  if (attributionColumnsAvailable && attribution) {
    baseFields.ModelUsed = attribution.model
    baseFields.ModelTier = attribution.tier
    baseFields.CacheCreationTokens = usage?.cacheCreation ?? null
  }
  try {
    await createRecord(tableId, baseFields, auth)
  } catch (err) {
    const msgText = err instanceof Error ? err.message : String(err)
    // PostgREST returns "Could not find the 'X' column" when the
    // schema's missing a column we're trying to write. Detect that
    // specific failure and retry without the optional columns — flag
    // them as unavailable so we don't try again this session. BOTH
    // optional column sets are dropped on this path: PostgREST names
    // only the FIRST missing column, so a partial retry could fail
    // again and lose the row (the audit's verifier caught this).
    if (
      (tokenColumnsAvailable && usage) || (attributionColumnsAvailable && attribution)
    ) {
      if (!/column.*does not exist|could not find the .* column|PGRST204/i.test(msgText)) {
        throw err
      }
      console.warn(
        '[chat] optional ChatHistory columns missing — retrying without token/attribution fields; run scripts/migrations/2026-06-15-add-token-usage-columns.sql and scripts/migrations/2026-07-06-add-model-attribution-columns.sql via Supabase SQL editor.',
      )
      tokenColumnsAvailable = false
      attributionColumnsAvailable = false
      delete baseFields.InputTokens
      delete baseFields.OutputTokens
      delete baseFields.CachedTokens
      delete baseFields.ModelUsed
      delete baseFields.ModelTier
      delete baseFields.CacheCreationTokens
      await createRecord(tableId, baseFields, auth)
    } else {
      throw err
    }
  }

  return { rewritten: { ...msg, content: rewrittenContent }, rewroteImages, attachments: finalAttachments }
}

/**
 * Vercel function-level timeout (devnote #100). Hobby tier defaults
 * to 10s; that's not enough for an AI tool round-trip plus NocoDB
 * throttle absorption (#99 ladder can take 60s in the worst case).
 * Hobby tier honors maxDuration up to 60s — Pro / Enterprise go
 * higher but 60s is plenty here. Without this set, Joe's chat was
 * silently dying mid-turn whenever NocoDB throttled hard: the
 * function killed itself, the client `fetch` hung waiting for a
 * response that would never arrive, and the user saw nothing happen
 * for several minutes until they navigated away.
 */
// feat/server-side-turn-resilience — this literal is the ONE value that
// can't be derived: Vercel reads `config.maxDuration` by static analysis
// at build time, so it must be a literal (not an imported constant). It
// MUST equal MAX_TURN_DURATION_S in ./_lib/turn-limits.ts. To go Pro:
// set both to 300 (and MAX_TURN_DURATION_MS to 300_000). The assertion
// below logs loudly if they ever drift.
export const config = { maxDuration: 60 }
if (config.maxDuration !== MAX_TURN_DURATION_S) {
  console.error(
    `[turn-limits] DRIFT: config.maxDuration=${config.maxDuration}s but MAX_TURN_DURATION_S=${MAX_TURN_DURATION_S}s — update the maxDuration literal in api/chat.ts to match the knob in turn-limits.ts`,
  )
}

/**
 * Casual-message detector for context-block suppression (devnote
 * #105). Returns true when the user's current message looks like
 * pure conversation — short, no action verbs, no photos.
 *
 * Used at the system-prompt build site: when the message is
 * casual, we drop the today's-entries and saved-meals blocks so
 * the AI isn't visually primed to "do something" with them. The
 * TOOL-CALL DISCRETION rule in BASE_SYSTEM is still in force; this
 * removes the temptation entirely.
 *
 * Conservative: returns false the moment ANY signal suggests the
 * user might want an action. A few false negatives (an action
 * message classified as casual) is fine — the prompt rules still
 * apply. False positives (a real action message classified as
 * casual, context dropped) would be worse because the AI would
 * lose info it needs.
 */
const ACTION_KEYWORDS_RE =
  /\b(log|logged|save|saved|add|added|delete|remove|update|edit|change|fix|correct|move|switch|set|list|show|find|search|check|read|look|review|summarise|summarize|how\s+many|how\s+much|what\s+did|what's\s+my|what\s+do\s+i|left|remaining|so\s+far|today|yesterday|breakfast|lunch|dinner|snack|drink|meal|usual|calories|protein|carbs|fat|macros|diary|entry|entries|food|ate|had|eaten|drank)\b/i

/**
 * Map a tool name to the rejection-cap CATEGORY it belongs to
 * (devnote #130). Singular and bulk variants of the same write share
 * one bucket so the AI can't reset the per-turn cap by switching
 * between them — Joe hit this on the "Just one fritter" turn where
 * `save_food_entries` got 2 rejections, then the AI switched to
 * `save_food_entry` and got 2 more before stopping.
 *
 * Tools outside the three write categories return their literal name
 * so they each get their own (independent) counter, which matches the
 * original #98 behavior for non-write tools.
 */
export function toolCategoryForRejectionCap(toolName: string): string {
  if (toolName === 'save_food_entry' || toolName === 'save_food_entries') return 'save_food_entry'
  if (toolName === 'update_food_entry' || toolName === 'update_food_entries') return 'update_food_entry'
  if (toolName === 'delete_food_entry' || toolName === 'delete_food_entries') return 'delete_food_entry'
  return toolName
}

export function isCasualUserMessage(msg: { text: string; hasImages: boolean }): boolean {
  // Images always trigger context — even a "ok" photo is likely
  // food + meal-time intent. Never strip context when an image is
  // attached.
  if (msg.hasImages) return false
  const text = msg.text.trim()
  if (!text) return false
  // Short messages WITHOUT any action keyword are casual.
  // Length cap is conservative — most "log my burger" type messages
  // are >30 chars; greetings are usually <20.
  if (text.length <= 50 && !ACTION_KEYWORDS_RE.test(text)) return true
  // Even slightly longer messages with no action keyword: still
  // casual (e.g., "Hey how are you doing today? Just checking in.")
  // Cap at ~120 to avoid stripping context from a long narrative
  // log ("I had a burger and fries for lunch, plus a Diet Coke...").
  if (text.length <= 120 && !ACTION_KEYWORDS_RE.test(text)) return true
  return false
}

/**
 * Friendly phase label for a tool call (#103). Used to emit live-
 * status events from the server-side SSE stream. Server-side
 * duplicate of the client mapping in src/lib/tool-display-names.ts
 * — kept here so the chat handler doesn't import from src/. Names
 * intentionally identical so the user sees the same wording across
 * historic tool cards and live narration.
 */
/**
 * Translate JS-shaped error messages to a friendly chat-bubble
 * sentence (devnote #116). The raw `choice is not defined` and
 * similar developer-language errors used to leak verbatim into
 * the user's chat ("AI Failed: choice is not defined"). They
 * look like bugs to a user because they ARE bugs — but we still
 * want a recoverable UX while we fix them.
 *
 * Patterns covered:
 *   - "X is not defined" (ReferenceError)
 *   - "Cannot read properties of undefined" / "of null"
 *   - "X is not a function" (TypeError on wrong call)
 *   - "Unexpected token" / "Invalid JSON" (SyntaxError)
 *
 * Anything else passes through with a trailing period if missing
 * — those are legitimate AI / OpenRouter error messages that the
 * user can act on (e.g., "OpenRouter 503").
 */
/**
 * Walk the assistant + tool messages accumulated during the turn
 * and produce a one-line natural-language summary of what got done
 * (devnote #127). Drives both the synthetic continuation-offer
 * assistant message AND the client's decision on whether to soft-
 * report the soft-timeout (toolCount > 0 means real work landed).
 *
 * Read tools (list_entries, list_saved_meals, web_search) only count
 * when they were the actual user-facing accomplishment — most of the
 * time they're context-gathering for a downstream save/update that
 * already gets credited. We skip them to avoid noisy summaries like
 * "I read your diary, then read it again, then read your saved
 * meals."
 */
export function summarizeCompletedWork(messages: Array<{ role: string; content?: unknown; tool_calls?: Array<{ id: string; function: { name: string } }>; tool_call_id?: string }>): {
  summary: string
  toolCount: number
} {
  const callNames = new Map<string, string>()
  for (const m of messages) {
    if (m.role === 'assistant' && m.tool_calls) {
      for (const tc of m.tool_calls) callNames.set(tc.id, tc.function.name)
    }
  }
  const completed: string[] = []
  for (const m of messages) {
    if (m.role !== 'tool' || !m.tool_call_id) continue
    let result: {
      ok?: boolean
      entry?: { Title?: string }
      entries?: Array<{ Title?: string }>
      logged_count?: number
      updated_count?: number
      deleted_count?: number
    }
    try {
      const raw = typeof m.content === 'string' ? m.content : ''
      result = JSON.parse(raw)
    } catch {
      continue
    }
    if (result.ok === false) continue
    const toolName = callNames.get(m.tool_call_id) ?? 'tool'
    if (toolName === 'save_food_entry' && result.entry?.Title) {
      completed.push(`logged '${result.entry.Title}'`)
    } else if (toolName === 'save_food_entries' && Array.isArray(result.entries)) {
      const titles = result.entries.map((e) => e?.Title).filter((t): t is string => !!t)
      if (titles.length) {
        const preview = titles
          .slice(0, 3)
          .map((t) => `'${t}'`)
          .join(', ')
        const suffix = titles.length > 3 ? `, +${titles.length - 3} more` : ''
        completed.push(`logged ${titles.length} entries (${preview}${suffix})`)
      }
    } else if (toolName === 'update_food_entry' && result.entry?.Title) {
      completed.push(`updated '${result.entry.Title}'`)
    } else if (toolName === 'update_food_entries') {
      const n = result.updated_count ?? (result.entries?.length ?? 0)
      if (n > 0) completed.push(`updated ${n} entries`)
    } else if (toolName === 'delete_food_entry') {
      completed.push('deleted an entry')
    } else if (toolName === 'delete_food_entries') {
      const n = result.deleted_count ?? 0
      if (n > 0) completed.push(`deleted ${n} entries`)
    } else if (toolName === 'save_meal') {
      completed.push('saved a meal')
    } else if (toolName === 'log_saved_meal' && result.entry?.Title) {
      completed.push(`logged saved meal '${result.entry.Title}'`)
    } else if (toolName === 'log_devnote') {
      completed.push('filed a dev note')
    } else if (toolName === 'web_search') {
      // Counts only when the search was the user's actual ask
      // (rare — usually a step toward a save). Keep mildly muted.
      completed.push('ran a web search')
    }
    // list_entries and list_saved_meals deliberately skipped — they
    // are context reads, not user-facing work.
  }
  return {
    summary: completed.length
      ? `So far: ${completed.join('; ')}.`
      : 'I started working on that but didn\'t finish any pieces before time ran out.',
    toolCount: completed.length,
  }
}

export const UNEXPECTED_RESPONSE_MESSAGE = 'the AI service returned an unexpected response.'

export function friendlyifyModelError(raw: string): string {
  const looksLikeJsError =
    /\bis not defined\b|cannot read propert(y|ies)|is not a function\b|unexpected token|invalid json|undefined is not/i.test(
      raw,
    )
  if (looksLikeJsError) {
    console.warn(`[chat] sanitised JS error from user-facing message: ${raw}`)
    return UNEXPECTED_RESPONSE_MESSAGE
  }
  return raw.endsWith('.') || raw.endsWith('!') ? raw : `${raw}.`
}

/**
 * #203 — turn a failed-turn raw error into (a) a user-facing message
 * and (b) a non-user-facing `diagnostic` for triage.
 *
 * `friendlyifyModelError` deliberately masks JS-shaped throws
 * ("X is not defined", "Cannot read properties of undefined",
 * "Unexpected token … in JSON") down to a single generic line so we
 * never leak internals to the user (#116). But on a multimodal turn
 * that masking produced a dead end: Joe sent text + 3 photos, the
 * turn threw somewhere in the pipeline, and all he saw was "the AI
 * service returned an unexpected response" with no way forward — and
 * the real cause was only `console.warn`'d server-side, so the
 * auto-filed DevNote held nothing actionable either.
 *
 * This keeps the user message clean but:
 *   - when the failed turn carried MORE THAN ONE image and the error
 *     was the generic masked kind, swaps in an actionable hint to
 *     send one photo at a time (the common, recoverable cause —
 *     multi-image turns are heavier and likelier to trip a limit or
 *     a provider hiccup), and
 *   - ALWAYS returns the raw message as `diagnostic` so the caller
 *     can ship it to the client's auto-bug reporter. The next
 *     "unexpected response" lands in triage with the real error
 *     attached instead of being opaque.
 *
 * Throttle / timeout / abort messages are handled by their own
 * branches upstream and never reach here.
 */
export function describeModelFailure(
  rawMessage: string,
  opts: { imageCount: number },
): { message: string; diagnostic: string } {
  const friendly = friendlyifyModelError(rawMessage)
  const wasMasked = friendly === UNEXPECTED_RESPONSE_MESSAGE
  if (wasMasked && opts.imageCount > 1) {
    return {
      message: `I couldn't process those ${opts.imageCount} photos together. Try sending one photo at a time.`,
      diagnostic: rawMessage,
    }
  }
  return { message: friendly, diagnostic: rawMessage }
}

function toolPhaseLabel(toolName: string, rawArgs: string): string {
  let args: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(rawArgs)
    if (parsed && typeof parsed === 'object') args = parsed as Record<string, unknown>
  } catch {
    /* ignore — args will be empty */
  }
  const s = (v: unknown, fallback: string) =>
    typeof v === 'string' && v.length > 0 ? v : fallback
  const n = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) ? v : null
  const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

  switch (toolName) {
    case 'save_food_entry':
      return `Logging ${s(args.title, 'entry')}…`
    case 'save_food_entries': {
      const e = arr(args.entries)
      if (e.length === 1) return `Logging ${s((e[0] as Record<string, unknown>)?.title, 'entry')}…`
      return `Logging ${e.length} entries…`
    }
    case 'update_food_entry': {
      const id = n(args.entry_id)
      return id != null ? `Updating entry #${id}…` : 'Updating entry…'
    }
    case 'update_food_entries': {
      const c = arr(args.entries).length
      return `Updating ${c} ${c === 1 ? 'entry' : 'entries'}…`
    }
    case 'delete_food_entry': {
      const id = n(args.entry_id)
      return id != null ? `Deleting entry #${id}…` : 'Deleting entry…'
    }
    case 'delete_food_entries': {
      const c = arr(args.entry_ids).length
      return `Deleting ${c} ${c === 1 ? 'entry' : 'entries'}…`
    }
    case 'list_entries':
      return 'Looking up older entries…'
    case 'log_devnote':
      return `Logging dev note: ${s(args.title, 'note')}…`
    case 'web_search': {
      const q = s(args.query, '')
      return q ? `Searching the web for "${q}"…` : 'Searching the web…'
    }
    case 'list_saved_meals':
      return s(args.query, '')
        ? `Searching saved meals: "${args.query as string}"…`
        : 'Reading saved meals…'
    case 'save_meal':
      return `Saving meal: ${s(args.title, 'meal')}…`
    case 'log_saved_meal': {
      const id = n(args.meal_id)
      return id != null ? `Logging saved meal #${id}…` : 'Logging saved meal…'
    }
    default:
      return `Running ${toolName.replace(/_/g, ' ')}…`
  }
}

/**
 * Server-side mirror of src/lib/images.ts MAX_IMAGES_PER_SEND (#126).
 * Hard cap on images per chat call — the safety net below uses it to
 * reject before we ever commit SSE headers. The client enforces the
 * same number at attach / paste time, so reaching this branch means
 * either a stale PWA bundle (didn't pick up #126 yet) OR a non-app
 * caller. If you change the number here, change it there too.
 */
const MAX_IMAGES_PER_SEND = 4

/**
 * Project a list_entries result down to the fields the MODEL needs before
 * re-feeding it into context on later tool rounds (token-cost-audit #4).
 *
 * list_entries returns full FoodEntry rows — Description, Citations,
 * Photos, and CreatedAt/UpdatedAt audit columns — that the model re-reads
 * verbatim on every subsequent round of the same turn. A "delete all the
 * X" flow can re-ship ~16K tokens of row JSON per round across ~7 rounds.
 * The model only needs id / title / macros / time / meal to match rows for
 * delete/update or to summarize the day. We drop the heavy fields but keep
 * EVERY row (no cap) so "summarize my week" totals stay complete.
 *
 * Only the in-context copy the model re-reads is trimmed; the FULL result
 * is still persisted to ChatHistory and returned to the client untouched,
 * so the UI card and next-turn audit trail are unaffected.
 */
const SLIM_ENTRY_FIELDS = [
  'Id',
  'Title',
  'Calories',
  'Protein_g',
  'Carbs_g',
  'Fat_g',
  'DateTime',
  'Meal',
] as const

function slimToolResultForModel(result: ToolResult): ToolResult {
  if (!result.ok || !Array.isArray(result.entries) || result.entries.length === 0) {
    return result
  }
  const slim = result.entries.map((row) => {
    const out: Record<string, unknown> = {}
    for (const f of SLIM_ENTRY_FIELDS) if (f in row) out[f] = row[f]
    return out
  })
  return { ...result, entries: slim }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Every /api route requires a device key or the agent token (api/_lib/access.ts).
  if (!requireAccess(req, res)) return
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method not allowed' })
    return
  }

  // #126 — image-count gate runs BEFORE any SSE headers are committed
  // so we can still return a plain JSON 400. Once flushHeaders has run
  // (below) the response is locked into text/event-stream and we'd be
  // forced to surface this via an in-stream `error` event instead.
  {
    const rawMessage = (req.body as { message?: { content?: unknown } } | undefined)?.message
    const content = rawMessage?.content
    if (Array.isArray(content)) {
      const imageCount = content.filter(
        (p) => p && typeof p === 'object' && (p as { type?: unknown }).type === 'image_url',
      ).length
      if (imageCount > MAX_IMAGES_PER_SEND) {
        console.warn(`[chat] rejecting request: ${imageCount} images > ${MAX_IMAGES_PER_SEND} cap`)
        res.status(400).json({
          error: 'too_many_images',
          user_facing_hint: `Maximum ${MAX_IMAGES_PER_SEND} images per message. Send them in batches.`,
          imageCount,
          max: MAX_IMAGES_PER_SEND,
        })
        return
      }
    }
  }

  // #120 Phase D — pick the right Supabase auth-header pair for this
  // request. Service-role today (no JWT on the wire pre-Phase-E),
  // user-scoped once the client starts sending Authorization: Bearer
  // headers. The same `auth` flows through every downstream adapter
  // call: helper fns (fetchTodayContext, fetchSavedMealsContext,
  // persistMessage), inline createRecord/listRecords calls in the
  // streaming loop, AND the executeTool ctx so save/update/delete
  // tool branches honour the same identity.
  const auth = getAuthHeadersFromRequest(req)

  // P0 (#103): SSE streaming. Emit progressive phase events so the
  // client can show real-time narration ("Reading your diary…",
  // "Thinking…", "Logging Chicken Burrito…") instead of a static
  // "Thinking…" forever. The final event carries the same
  // newMessages payload the old JSON response used to return — so
  // the client's downstream handling stays identical.
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no') // some proxies otherwise buffer SSE
  // flushHeaders is missing on some Vercel runtime versions — guard it.
  type FlushableRes = VercelResponse & { flushHeaders?: () => void }
  ;(res as FlushableRes).flushHeaders?.()

  let streamEnded = false
  let finalEmitted = false
  const emit = (event: string, data: unknown) => {
    if (streamEnded) return
    if (event === 'final') finalEmitted = true
    try {
      res.write(`event: ${event}\n`)
      res.write(`data: ${JSON.stringify(data)}\n\n`)
    } catch (err) {
      console.warn('[chat-stream] emit failed:', err instanceof Error ? err.message : err)
    }
  }
  const phase = (label: string) => emit('phase', { label })
  const endStream = () => {
    if (streamEnded) return
    streamEnded = true
    try {
      res.end()
    } catch {
      /* already ended */
    }
  }

  /**
   * Soft watchdog (#134). The Vercel runtime hard-kills this function
   * at maxDuration=60s with a SIGTERM that tears down the response
   * socket before our outer try/catch can run — the client sees the
   * stream close with no `final` or `error` event and surfaces
   * "stream ended without a final response" (Joe's #133 report).
   *
   * The watchdog fires at 55s, aborts the in-flight OpenRouter
   * stream so the inner `for await` throws cleanly, emits a `final`
   * event carrying whatever newMessages have been persisted so far,
   * and ends the stream. We get 5s of headroom before Vercel
   * intervenes — enough for one emit + res.end roundtrip.
   *
   * The AbortController's signal is plumbed into callOpenRouterStream
   * so a slow OR call also gets cancelled when the watchdog fires.
   */
  // SOFT_TIMEOUT_MS is derived from the maxDuration knob (turn-limits.ts).
  const orAbort = new AbortController()
  let softTimedOut = false
  const watchdogTimer = setTimeout(() => {
    softTimedOut = true
    orAbort.abort(new DOMException('chat: soft timeout', 'TimeoutError'))
    console.warn(`[chat-stream] soft watchdog fired at ${SOFT_TIMEOUT_MS}ms`)
    // The inner for-await over the OR stream catches the AbortError,
    // sets modelError, breaks the round loop. The natural flow then
    // reaches the friendlyModelError remap below, which detects
    // softTimedOut and substitutes a user-actionable message before
    // emitting 'final'. We do NOT emit from the timer itself — the
    // natural flow needs to run the persistInline of the fallback
    // assistant message first, which is what makes the next turn
    // recoverable.
  }, SOFT_TIMEOUT_MS)

  // #203 — image count hoisted to handler scope so the outer catch
  // (which now surfaces a multimodal-aware error + diagnostic) can read
  // it. `body`/`userMsg`/`imageParts` are all try-scoped, so the catch
  // could not otherwise see the count. Defaults to 0 → a throw before
  // we parse the body yields the plain generic message, never the
  // "N photos" hint.
  let imageParts = 0
  try {
    const body = req.body as {
      message: ORMessage
      model?: string
      clientNow?: string
      userActionContext?: string
      /**
       * Pre-uploaded attachment metadata for the user's images (devnote
       * #67). When present, persistMessage uses these directly for the
       * ChatHistory row's Attachments column and skips the data-URL
       * upload loop. Order matches the order images appear in
       * `message.content` parts.
       */
      userMessageAttachments?: NocoAttachmentMeta[]
      /**
       * True when this is the client's automatic "Continue." after a
       * partialContinuation (#128/#134) rather than something the user typed.
       * Read in two places (skip the ChatHistory persist; tell
       * buildTemporalContext there's no just-persisted row to skip over), and
       * was missing from this type in both — a latent api/ error, which this
       * file is not covered by `tsc -b`.
       */
      continuation?: boolean
    }
    if (!body?.message?.role) {
      res.status(400).json({ error: 'message required' })
      return
    }

    // Observability log for the image-payload pipeline (devnote #70).
    // Post-#67 the client uploads images via /api/upload-images first
    // and sends only hosted URLs in the chat body; dataUrlParts SHOULD
    // always be 0. If it's non-zero in production, an old client
    // bundle is still in use (SW didn't update) — the legacy data-URL
    // fallback in persistMessage still handles it, but the request is
    // subject to Vercel's ~4.5 MB body limit and may 413.
    const userMsg = body.message
    imageParts = Array.isArray(userMsg.content)
      ? userMsg.content.filter((p) => p.type === 'image_url').length
      : 0
    const dataUrlParts = Array.isArray(userMsg.content)
      ? userMsg.content.filter(
          (p) => p.type === 'image_url' && p.image_url.url.startsWith('data:'),
        ).length
      : 0
    const preUploaded = body.userMessageAttachments?.length ?? 0
    if (dataUrlParts > 0) {
      console.warn(
        `[chat] received ${dataUrlParts} inline data: URL(s) on user message — client should be using /api/upload-images first (#67). Falling back to server-side upload; subject to ~4.5 MB body cap.`,
      )
    }
    console.log(
      `[chat] images=${imageParts} preUploaded=${preUploaded} dataUrls=${dataUrlParts}`,
    )

    // perf/model-routing-tiered — the model is no longer client-chosen.
    // The server picks the tier autonomously below, once the on-wire
    // conversation is assembled (so the context-size heuristic sees the
    // real, post-compaction input). body.model is intentionally ignored.
    const tableId = tableIds.chatHistory()
    const persistErrors: string[] = []

    // #111 — phase events ONLY for actual AI actions (tool calls).
    // Plumbing/setup work happens silently; the client's default
    // "Thinking…" remains visible until a tool actually fires.
    //
    // STEP 1: Save the user's message FIRST, before anything else can fail.
    // This guarantees the user's input is never lost — even if OpenRouter is
    // down, the rate limiter trips, or the model selection is bad. The model
    // call happens in step 3 below.
    //
    // #134 — EXCEPTION: the synthetic "Continue." that the client
    // auto-fires when the soft watchdog returned a partialContinuation
    // (#128) is NOT persisted. Joe's UX feedback: those bubbles look
    // weird in the chat because he never typed them. The message is
    // still appended to fullMessages below so the AI sees it in
    // conversation context — we just skip the ChatHistory write so the
    // thread shows continuous AI work instead of "Continue. / reply /
    // Continue. / reply / Continue. / reply". The manual Continue
    // button (post-ceiling fallback) does NOT set body.continuation
    // and follows the normal persist path — that one IS a user action.
    let userRewritten: ORMessage = body.message
    let userImagesUploaded = false
    let recentUserAttachments: NocoAttachmentMeta[] = []
    if (body.continuation === true) {
      console.log('[chat] continuation auto-fire — skipping user-message persist (#134)')
    } else {
      try {
        const out = await persistMessage(body.message, tableId, body.userMessageAttachments, auth)
        userRewritten = out.rewritten
        userImagesUploaded = out.rewroteImages
        recentUserAttachments = out.attachments
      } catch (err) {
        persistErrors.push(`user message: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // Extract the user's most-recent text + image presence for the
    // server-side save/update guardrail (devnote #88 → relaxed #97).
    // The guardrail runs in executeTool and rejects any tool call
    // whose proposed items aren't grounded in the user's recent
    // words. #97 widened the window from JUST the latest message to
    // the LAST 3-5 (3 for CREATEs, 5 for UPDATEs against the
    // existing row title), so the full collection is built below
    // after the DB read pulls earlier user messages.
    const currentUserMessage = extractUserMessageContext(body.message)

    // STEP 2: Pull the conversation from the DB.
    //
    // We then ensure body.message is the conversation's tail EXACTLY
    // ONCE, independent of NocoDB's read-after-write consistency
    // (devnotes #69, #74). The earlier text-comparison dedupe was
    // fragile for image-only messages — userTextContent returned ''
    // for both our just-persisted row AND any earlier image-only
    // user, and the comparison logic depended on subtle role/content
    // shapes that didn't always survive the round-trip.
    //
    // Belt-and-bracelets replacement: STRIP every trailing user row
    // from fromDb, then ALWAYS append body.message. The just-persisted
    // user is always at the tail when the read is consistent; on a
    // stale read no user is at the tail and the strip is a no-op.
    // Either way, body.message is the only user at the tail of
    // fullMessages — so the conversation we eventually pass to
    // OpenRouter is guaranteed to end with `user`, regardless of
    // content shape.
    //
    // Edge case: an orphan-user from a previous turn that never got an
    // assistant response would also be stripped. That's acceptable —
    // it means we lose context for the prior failed turn but the
    // current send still goes through cleanly. Far better than the
    // alternative of Bedrock 400-ing because of a trailing assistant.
    // Paginated full read (devnote #90). NocoDB Cloud caps single
    // responses at pageSize=100. The previous limit:1000 silently
    // truncated to the OLDEST 100 messages — once the table grew
    // past 100, the AI's "conversation history" was a stale slice
    // and the most recent turns never reached the model. Plausible
    // contributor to the multi-round hallucination saga
    // (#84/#85/#88) where the AI kept re-logging yesterday's items.
    // P0 unstick (devnote #103). EVERY NocoDB read here is now
    // guarded — when the throttler is hot or the breaker is open,
    // we fall through with empty defaults and STILL call OpenRouter.
    // Previously these reads were outside any try/catch, so a single
    // 429 anywhere here killed the whole turn with a 500 and the
    // user got no AI response at all. Joe was seeing "Thinking…"
    // forever because the chat function couldn't even reach the
    // model call.
    //
    // Degraded-mode contract: the AI still produces a response, but
    // operates on:
    //   - empty conversation history (no prior turns)
    //   - empty today-context (no entries to reference)
    //   - empty saved-meals list
    // The INFRA STATUS line below tells the AI when context is
    // degraded so it can acknowledge ("I can't see your prior
    // entries right now, but here's what I can answer…") instead
    // of acting surprised.
    let historyDegraded = false
    let historyRows: Record<string, unknown>[] = []
    let historyPages = 0
    try {
      const historyResult = await listAllRecords<Record<string, unknown>>(tableId, {
        sort: 'Id',
      }, auth)
      historyRows = historyResult.list
      historyPages = historyResult.pagesFetched
      console.log(
        `[chat] history fetch: ${historyRows.length} rows in ${historyPages} page(s); totalRows=${historyResult.pageInfo.totalRows}`,
      )
    } catch (err) {
      historyDegraded = true
      console.warn('[chat] history fetch DEGRADED — proceeding with empty history:', err instanceof Error ? err.message : err)
    }
    // #143-3 — runaway-loop hard cap. Count assistant rows since the
    // most recent user row in DB history; if that's already ≥ N, the
    // client is in some kind of retry storm (manual or via the #128
    // auto-continue chain after #141's effect-toggle fix) and we
    // refuse to add another OpenRouter call to the pile.
    //
    // Defense in depth — #141 fixed the useEffect re-fire bug on the
    // client, but ANY future client regression that hits the chain
    // can no longer rack up server cost: the server itself enforces
    // the ceiling. MAX_CONSECUTIVE_ASSISTANTS is generous (10) so
    // legitimate long tool-loop turns finish; only true runaways
    // trip the cap.
    //
    // The token audit (#143) found that the 6/14 runaway emitted 51
    // assistant rows for one user msg — well above any legitimate
    // tool-loop budget. MAX_CONSECUTIVE_ASSISTANTS (turn-limits.ts) is
    // kept ABOVE MAX_TOOL_ROUNDS so a single legit long turn (one
    // assistant row per round) can't trip this guard on the next
    // auto-continue — while still catching a real retry storm.
    let consecutiveAssistantsSinceUser = 0
    for (let i = historyRows.length - 1; i >= 0; i--) {
      const role = historyRows[i].Role as string | undefined
      if (role === 'user') break
      if (role === 'assistant') consecutiveAssistantsSinceUser++
    }
    if (consecutiveAssistantsSinceUser >= MAX_CONSECUTIVE_ASSISTANTS) {
      console.warn(
        `[chat] runaway-loop guard tripped — ${consecutiveAssistantsSinceUser} consecutive assistants since last user msg, refusing to call OpenRouter`,
      )
      clearTimeout(watchdogTimer)
      emit('final', {
        newMessages: [],
        modelError:
          'This turn already used the full round budget. Send a new message to start a fresh turn.',
      })
      endStream()
      return
    }

    // #143-2 — strip images from historical user messages. The CURRENT
    // turn's image lives on body.message (appended below) and is the
    // only one the model needs to vision against. Older turns keep
    // their textual log; rewinding to re-vision a prior photo would
    // mean re-sending ~1750 tokens per image per call, $0.005 each.
    //
    // Day-separation: annotateNewDayMarkers stamps EVERY user message with its
    // local date + wall clock so the model can tell yesterday's food from
    // today's (the conversation crosses midnight — and multi-day gaps —
    // silently). `dayMeta` carries the per-message local day forward so the
    // stale-history cutoff below can date-scope the retained window.
    const { offsetMinutes: clientOffsetMinutes } = inferTodayBounds(body.clientNow)
    const dayMeta = new Map<ORMessage, MessageDayMeta>()
    const fromDb = annotateNewDayMarkers(historyRows, clientOffsetMinutes, dayMeta)

    const baseHistory = [...fromDb]
    let strippedTrailingUsers = 0
    while (
      baseHistory.length > 0 &&
      baseHistory[baseHistory.length - 1].role === 'user'
    ) {
      baseHistory.pop()
      strippedTrailingUsers++
    }
    // The current turn is re-appended RAW (the annotated, just-persisted copy
    // was popped above), so stamp a fresh copy here — otherwise the one
    // message the model is actually answering is the only undated one in the
    // transcript, and it reads as belonging to whatever day the marker above
    // it named. body.message itself stays marker-free for the persist path
    // and the client echo.
    const parsedClientNow = parseClientNow(body.clientNow)
    const currentTurnMessage = parsedClientNow
      ? markCurrentTurn(
          body.message,
          baseHistory,
          dayMeta,
          parsedClientNow.localDate,
          parsedClientNow.localTime,
        )
      : body.message
    const fullMessages: ORMessage[] = [...baseHistory, currentTurnMessage]

    // #109 Phase 1.1 — SKIP context fetches entirely for casual
    // messages. The previous #105 only gated the prompt strings
    // but still hit NocoDB for both today's-entries and
    // saved-meals on every "Hello", contributing to the 5 req/s
    // throttle storm identified in the #107 audit.
    //
    // Now: classify the user message FIRST, and only fire the
    // Promise.all of context fetches when the message is non-
    // casual. For a casual message both context strings stay
    // empty and the system prompt skips those blocks entirely.
    const messageIsCasual = isCasualUserMessage(currentUserMessage)
    let todayContext = ''
    let savedMealsContext = ''
    let todayDegraded = false
    let mealsDegraded = false
    if (messageIsCasual) {
      console.log(
        '[chat] casual message — skipping today/meals NocoDB fetches (saves 2 reqs)',
      )
    } else {
      await Promise.all([
        (async () => {
          try {
            todayContext = await fetchTodayContext(body.clientNow, auth)
          } catch (err) {
            todayDegraded = true
            console.warn(
              '[chat] fetchTodayContext DEGRADED:',
              err instanceof Error ? err.message : err,
            )
          }
        })(),
        (async () => {
          try {
            savedMealsContext = await fetchSavedMealsContext(auth)
          } catch (err) {
            mealsDegraded = true
            console.warn(
              '[chat] fetchSavedMealsContext DEGRADED:',
              err instanceof Error ? err.message : err,
            )
          }
        })(),
      ])
    }
    const { nowText } = inferTodayBounds(body.clientNow)
    // Stale-history cutoff. Verbatim context is capped by AGE as well as by
    // turn count: keep today + the previous VERBATIM_HISTORY_DAYS-1 local days
    // (so "same as yesterday" still resolves from the transcript) and let
    // anything older live on as dated prose in the compaction summary. Without
    // this, a thread untouched for a week hands the model six week-old turns in
    // the immediately-preceding slot and they read as live.
    const staleFloor = parsedClientNow
      ? staleHistorySplit(
          fullMessages,
          dayMeta,
          shiftDateString(parsedClientNow.localDate, -(VERBATIM_HISTORY_DAYS - 1)),
        )
      : 0
    if (staleFloor > 0) {
      console.log(
        `[chat] stale-history cutoff: dropping ${staleFloor} message(s) older than ${VERBATIM_HISTORY_DAYS} local day(s) from verbatim context`,
      )
    }
    // maybeCompact may call OpenRouter (not NocoDB) for the summary
    // — wrap it too so a model hiccup doesn't sink the turn.
    let summary: string | null = null
    let recent: ORMessage[] = fullMessages
    try {
      const compacted = await maybeCompact(fullMessages, staleFloor)
      summary = compacted.summary
      recent = compacted.recent
    } catch (err) {
      console.warn('[chat] maybeCompact DEGRADED — using full history:', err instanceof Error ? err.message : err)
    }
    const userActionContext =
      typeof body.userActionContext === 'string' && body.userActionContext.trim()
        ? body.userActionContext.trim()
        : null
    // Temporal context: "Today is <weekday>" + stale-gap hint (#76) or an
    // explicit DAY BOUNDARY notice when the previous user message was on an
    // earlier local day. Uses raw NocoDB rows for CreatedAt since the
    // rowToMessage projection drops it.
    const staleSinceText = buildTemporalContext(
      historyRows,
      body.clientNow,
      /* currentTurnPersisted */ body.continuation !== true,
    )
    // Server-side circuit breaker state (#102). When open, the
    // system prompt warns the AI that NocoDB writes will fail so it
    // doesn't even attempt them — saves 1-2 tool rounds of futile
    // calls per turn during a throttle storm.
    const serverCircuit = getServerCircuitState()
    const anyDegraded = historyDegraded || todayDegraded || mealsDegraded
    let infraStatus: string
    if (serverCircuit.open) {
      infraStatus = `Database is rate-limited (circuit open until ${new Date(serverCircuit.openUntil).toISOString()}). DO NOT attempt save/update/delete/list tools — they will fail. Acknowledge to the user that the database is throttled and ask them to retry shortly.`
    } else if (anyDegraded) {
      // #103 degraded mode — we still get to respond, but with
      // empty context. Tell the AI what's missing so it can frame
      // its reply honestly.
      const missing: string[] = []
      if (historyDegraded) missing.push('conversation history')
      if (todayDegraded) missing.push("today's diary entries")
      if (mealsDegraded) missing.push('saved meals')
      infraStatus = `Database degraded — missing context: ${missing.join(', ')}. Acknowledge to the user that you can't see their ${missing.join(' / ')} right now and ask them to repeat any specifics. DO NOT attempt save/update/delete tools — they will likely fail too.`
    } else {
      infraStatus = 'All systems normal.'
    }
    // messageIsCasual + the empty context strings are computed
    // above (#109 Phase 1.1 — fetches skipped, not just prompt
    // strings). Just forward into buildSystemPrompt.
    const { staticBlock, dynamicBlock } = buildSystemPrompt(
      messageIsCasual ? '' : todayContext,
      messageIsCasual ? '' : savedMealsContext,
      nowText,
      summary,
      userActionContext,
      staleSinceText,
      infraStatus,
    )
    // Recompute the joined string ONCE for the existing diagnostic
    // logs below that still read it as one blob. The on-wire request
    // uses the two-block shape (cache marker on static block) instead.
    const systemPrompt = `${staticBlock}\n\n${dynamicBlock}`

    // STEP 3: Run the model loop. If this throws, we still return 200 — the
    // user message is already saved and the client gets a clear error to show.
    //
    // #190 — system content is now an array of two text blocks so we
    // can mark the static BASE_SYSTEM portion as cacheable. The
    // dynamic block (clock, today's entries, saved meals, summary)
    // sits below the cache marker and is read fresh on every call.
    // OpenRouter passes cache_control through to Anthropic which
    // serves the static block from cache after the first request.
    const conversation: ORMessage[] = [
      {
        role: 'system',
        content: [
          { type: 'text', text: staticBlock, cache_control: { type: 'ephemeral', ttl: '1h' } },
          ...(dynamicBlock.length > 0
            ? [{ type: 'text' as const, text: dynamicBlock }]
            : []),
        ],
      },
      ...recent,
    ]

    // perf/model-routing-tiered — autonomous tier selection. Estimate
    // the on-wire input size from the fully-assembled conversation
    // (system prompt + compacted history + current turn), then pick the
    // cheapest tier that fits: Haiku by default, Sonnet when the current
    // message carries an image (vision), Opus for heavy context. A
    // dev-only `?model_tier=` override is honored ONLY when the
    // ALLOW_MODEL_TIER_OVERRIDE env flag is set, so external production
    // requests can't force a tier.
    const rawTierOverride = (req.query as Record<string, unknown> | undefined)?.model_tier
    const overrideTier: ModelTier | null =
      process.env.ALLOW_MODEL_TIER_OVERRIDE === '1' && isModelTier(rawTierOverride)
        ? rawTierOverride
        : null
    const estimatedInputTokens = estimateTokensFromChars(JSON.stringify(conversation).length)
    const selectedTier = selectModelTier({
      imageCount: imageParts,
      estimatedInputTokens,
      overrideTier,
    })
    const model = modelForTier(selectedTier)
    console.log(
      `[chat] router → tier=${selectedTier} model=${model} imageCount=${imageParts} estInputTok=${estimatedInputTokens}${overrideTier ? ' (dev override)' : ''}`,
    )

    // Belt-and-suspenders for #69 / #74: ensure the conversation tail
    // is `user` before the FIRST OpenRouter call. The strip-and-append
    // in step 2 should already guarantee this, but a defensive check
    // here is the last line of defence against any upstream regression
    // (compaction edge case, history with an orphan-trailing assistant
    // from a glitched prior turn, etc.).
    //
    // Bedrock-hosted Claude rejects any conversation ending with an
    // assistant message as an unsupported "prefill" — strip those.
    // Orphan trailing tool messages (tool with no following user)
    // also get dropped; otherwise the next round-0 call would have a
    // tool at the tail without a user message after it, which is
    // similarly malformed.
    while (conversation.length > 1) {
      const tailRole = conversation[conversation.length - 1].role
      if (tailRole === 'assistant' || tailRole === 'tool') {
        const dropped = conversation.pop()
        console.warn(
          `[chat] stripped trailing ${dropped?.role} before LLM call (#74 invariant violated): hadToolCalls=${Boolean(dropped?.tool_calls?.length)}`,
        )
      } else {
        break
      }
    }

    // Debug log per #74: confirm the conversation ends with `user`
    // before we hand it to OpenRouter. If this ever logs anything
    // other than "user" in production, the strip-and-append in step 2
    // failed and we want to know.
    const finalTail = conversation[conversation.length - 1]
    console.log(
      `[chat] OpenRouter round 0 — conversation length=${conversation.length}, tail role=${finalTail?.role ?? 'none'}, strippedTrailingUsers=${strippedTrailingUsers}`,
    )

    // Prompt-rule + over-trim guardrail (devnote #84 / token-cost-audit).
    // Confirm in Vercel logs that the load-bearing BASE_SYSTEM rules AND
    // their anti-regression EXAMPLES actually reached the LLM. The header
    // checks prove the rule sections landed; the example checks prove a
    // future token trim didn't quietly gut the worked cases that prevent
    // the #84/#85/#117 phantom-logging and datetime regressions — the old
    // check only verified headers, so it passed even if every example was
    // cut. Any false here is a CRITICAL prompt regression to restore.
    const requiredMarkers: Array<[string, boolean]> = [
      ['MOST IMPORTANT RULE', systemPrompt.includes('MOST IMPORTANT RULE')],
      ['STOP-AND-LIST check', systemPrompt.includes('STOP-AND-LIST check')],
      ['DateTime DEFAULTS TO NOW', systemPrompt.includes('DateTime DEFAULTS TO NOW')],
      ['SOURCES — MANDATORY', systemPrompt.includes('SOURCES — MANDATORY')],
      // anti-bundling example: "I had a banana" vs prior-turn "chips & queso"
      [
        'anti-bundling example',
        systemPrompt.includes('I had a banana') && systemPrompt.includes('chips & queso'),
      ],
      // datetime=NOW example: the meatballs / "Use NOW" counter-case
      ['datetime-now example', systemPrompt.includes('meatballs') || systemPrompt.includes('Use NOW')],
    ]
    const missingMarkers = requiredMarkers.filter(([, ok]) => !ok).map(([name]) => name)
    if (missingMarkers.length > 0) {
      console.error(
        `[chat] CRITICAL prompt regression — missing required rule(s)/example(s): ${missingMarkers.join(', ')}. A token trim likely removed a load-bearing rule or worked example; restore it before relying on estimate/anti-phantom-log behavior.`,
      )
    }
    console.log(
      `[chat] prompt rules — ok=${missingMarkers.length === 0} missing=[${missingMarkers.join(',')}] promptLen=${systemPrompt.length} nowText="${nowText}"`,
    )
    // Model identity log (#88). After three prompt iterations failed
    // to fix the hallucination, we want to know if a smaller model is
    // the root cause. If `model` here is anything other than a top-tier
    // chat model (sonnet-4.6, gpt-4o, etc.), consider upgrading.
    console.log(`[chat] model=${model}`)
    // #204 — the #85 anti-hallucination rule check now lives in the
    // requiredMarkers / missingMarkers block above. The token-cost
    // prompt trim (909dd55) replaced the old
    // `const hasMostImportantRule/hasStopAndList/hasDateTimeNowRule`
    // markers with that array but left a stale reference to them here,
    // which threw `hasMostImportantRule is not defined` on EVERY chat
    // turn — masked by friendlyifyModelError to "the AI service
    // returned an unexpected response" (#203/#204, a full chat outage).
    // api/ is not covered by `tsc -b`, so the build never caught the
    // dangling reference. Block removed; coverage preserved above.

    const newMessages: ORMessage[] = []
    let modelError: string | undefined
    // perf/model-routing — accumulate real OpenRouter token usage across
    // the turn's rounds so we can log a per-turn cost estimate at the
    // routed model's rate (the before/after A/B counter). anyToolCallFired
    // drives the cost-tracker `function` dimension (agentic vs chat).
    let turnInputTokens = 0
    let turnOutputTokens = 0
    // Token-audit-v2 — cache telemetry for the honest turn-cost log.
    let turnCachedTokens = 0
    let turnCacheCreationTokens = 0
    let anyToolCallFired = false
    // #206 — empty-round recovery state (see the round loop below).
    let emptyRoundRetries = 0
    const MAX_EMPTY_ROUND_RETRIES = 1
    let turnIncompleteReason: string | null = null

    // Persist inline (devnote #96 enabler) — was previously a batched
    // for-loop after the tool round-trip completed. With batched
    // persistence the client polling /api/chathistory during `pending`
    // saw no new rows until the entire turn finished, so the
    // live-tool-status indicator had nothing to read. Persisting each
    // message as it's produced makes the assistant row (with
    // tool_calls) visible BEFORE the tool runs, and the tool result
    // row visible BEFORE the next AI call. That's exactly the signal
    // the client needs to render "Logging Chicken Burrito" etc. Each
    // persist is wrapped in try/catch so a single NocoDB hiccup
    // doesn't break the loop — failed rows are surfaced via
    // persistErrors in the response, same as before.
    const persistInline = async (
      msg: ORMessage,
      usage?: { input: number; output: number; cached: number; cacheCreation: number },
    ) => {
      // #120 Phase D — closure picks up the request-scoped `auth` so
      // every appended assistant/tool row gets persisted under the
      // same identity context as the rest of this turn.
      // #190 — assistant rows pass roundUsage so token counts land
      // on the persisted row. Tool/user rows pass undefined.
      // Token-audit-v2 — assistant rows also record which model/tier
      // produced them (closure over this turn's routing choice; the
      // model is fixed per turn). Keyed on role, not usage, so a row
      // whose usage chunk was lost still gets attributed.
      try {
        await persistMessage(
          msg,
          tableId,
          undefined,
          auth,
          usage,
          msg.role === 'assistant' ? { model, tier: selectedTier } : undefined,
        )
      } catch (err) {
        persistErrors.push(err instanceof Error ? err.message : String(err))
      }
    }

    // Build the recent-user-message window for the #97 guardrail.
    // Walk `conversation` backwards, collecting user messages in
    // most-recent-first order, up to 5. body.message is already at
    // the tail of `conversation` after the dedupe/append at STEP 2.
    const recentUserMessages: Array<{ text: string; hasImages: boolean }> = []
    for (let i = conversation.length - 1; i >= 0 && recentUserMessages.length < 5; i--) {
      const m = conversation[i]
      if (m.role === 'user') recentUserMessages.push(extractUserMessageContext(m))
    }
    void currentUserMessage // retained name for clarity above; window is what we pass below

    // Loop cap for repeated guardrail rejections (devnote #98, refined
    // in #130). The AI used to see "REJECTED" come back as a
    // tool_result, then try the exact same tool with slightly different
    // args, see another rejection, and burn through MAX_TOOL_ROUNDS (8)
    // without making progress. Track REJECTED-count per tool CATEGORY
    // (not per literal tool name — see toolCategoryForRejectionCap)
    // across the turn; after 2 rejections in a category, short-circuit
    // further calls of any tool in that category with a "must produce a
    // text response now" message.
    //
    // #130 — keying by category instead of name plugs the leak Joe hit
    // on the "Just one fritter" turn: the AI burned 2 rejections on
    // `save_food_entries` (plural), then SWITCHED to `save_food_entry`
    // (singular), getting 2 fresh attempts before stopping. Same write
    // operation; same rejection signal; should share the same cap.
    const rejectionsByCategory: Record<string, number> = {}
    const blockedCategories = new Set<string>()
    const REJECTION_LIMIT = 2

    // Turn-wide infrastructure-failure budget (devnote #102, extends
    // #98). When the count of throttled / circuit_open / network
    // error_types reaches INFRA_LIMIT, ALL further tool calls in
    // this turn short-circuit with a hard "stop attempting tools"
    // result. Different from blockedTools (which is per-tool); this
    // catches the "every tool I call returns throttled" case where
    // the AI keeps trying different tools instead of the same one.
    let infraFailures = 0
    const INFRA_LIMIT = 2
    let infraStopReason: string | null = null

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        // #113 Phase 3 — token streaming. Each round opens a stream
        // from OpenRouter; content deltas emit as `event: token` SSE
        // events so the client renders them progressively. Tool-call
        // deltas accumulate by index and we reconstruct the
        // tool_calls array when the stream ends.
        const stream = await callOpenRouterStream(
          {
            model,
            // Token-audit-v2 — per-request copy with a moving cache
            // breakpoint on the tail (see withTailCacheMarker). The
            // shared `conversation` array itself is never mutated.
            messages: withTailCacheMarker(conversation),
            tools: TOOLS,
            temperature: 0.3,
            // #190 — opt into the trailing usage chunk so we can
            // persist input/output/cached token counts per assistant
            // row. Without this flag, OpenRouter omits `usage` from
            // streaming responses entirely.
            stream_options: { include_usage: true },
          },
          { signal: orAbort.signal },
        )
        // Signal to the client that a fresh assistant message is
        // starting — round 0 wipes any prior in-progress buffer,
        // round 1+ starts a new bubble after the tool result above.
        emit('assistant_start', { round })
        let assistantContent = ''
        let finishReason: string | null = null
        let roundUsage: { input: number; output: number; cached: number; cacheCreation: number } | null = null
        const toolCallsByIdx = new Map<
          number,
          { id: string; type: 'function'; function: { name: string; arguments: string } }
        >()
        try {
          for await (const chunk of stream) {
            // #190 — capture the trailing usage chunk. With
            // stream_options.include_usage the final chunk before
            // [DONE] carries `usage` (and an empty `choices`).
            // Anthropic-via-OpenRouter reports cached reads in
            // prompt_tokens_details.cached_tokens. Save the latest
            // (most-complete) usage we see — some providers emit
            // multiple usage chunks during streaming.
            if (chunk.usage) {
              const u = chunk.usage
              roundUsage = {
                input: u.prompt_tokens ?? 0,
                output: u.completion_tokens ?? 0,
                cached:
                  u.prompt_tokens_details?.cached_tokens ??
                  u.cache_read_input_tokens ??
                  0,
                // Token-audit-v2 — cache WRITES were being dropped here,
                // making a cold cache-write round indistinguishable from
                // a cache miss (both showed cached=0) in the audit data.
                cacheCreation: u.cache_creation_input_tokens ?? 0,
              }
            }
            const c = chunk.choices?.[0]
            if (!c) continue
            const d = c.delta
            if (d?.content) {
              assistantContent += d.content
              emit('token', { text: d.content })
            }
            if (d?.tool_calls) {
              for (const tc of d.tool_calls) {
                const idx = tc.index
                let acc = toolCallsByIdx.get(idx)
                if (!acc) {
                  acc = { id: '', type: 'function', function: { name: '', arguments: '' } }
                  toolCallsByIdx.set(idx, acc)
                }
                if (tc.id) acc.id = tc.id
                if (tc.function?.name) acc.function.name = tc.function.name
                if (tc.function?.arguments) acc.function.arguments += tc.function.arguments
              }
            }
            if (c.finish_reason) finishReason = c.finish_reason
          }
        } catch (streamErr) {
          modelError = streamErr instanceof Error ? streamErr.message : String(streamErr)
          break
        }
        // #190 — diagnostic log. Joe will read these to verify
        // caching is hitting in production. cached>0 means the
        // prompt-caching wiring is working; cached=0 across multiple
        // calls within a 5-min window means something's wrong.
        if (roundUsage) {
          const cacheHitPct =
            roundUsage.input > 0
              ? Math.round((roundUsage.cached / roundUsage.input) * 100)
              : 0
          turnInputTokens += roundUsage.input
          turnOutputTokens += roundUsage.output
          turnCachedTokens += roundUsage.cached
          turnCacheCreationTokens += roundUsage.cacheCreation
          const roundCost = estimateTurnCostUsd(
            model,
            roundUsage.input,
            roundUsage.output,
            roundUsage.cached,
            roundUsage.cacheCreation,
          )
          console.log(
            `[chat] round ${round} usage: input=${roundUsage.input} output=${roundUsage.output} cached=${roundUsage.cached} cacheWrite=${roundUsage.cacheCreation} (${cacheHitPct}% cache hit) tier=${selectedTier} ~$${roundCost.toFixed(4)}`,
          )
        }
        const reconstructedToolCalls = Array.from(toolCallsByIdx.values()).filter(
          (t) => t.id && t.function.name,
        )
        // perf/model-routing — a tool fired this turn ⇒ `function=agentic`
        // for the cost tracker (unless it was a photo turn).
        if (reconstructedToolCalls.length > 0) anyToolCallFired = true

        // #206 — empty-round handling. An empty round (no text, no tool
        // calls) on round 0 just means the model said nothing; but on a
        // round AFTER a tool call it means the model failed to reason
        // over the tool results — the exact failure that produced Joe's
        // "turn didn't finish cleanly" infinite loop (intermittent model
        // flakiness after web_search). Two defenses, model-agnostic:
        //   (a) retry the round ONCE before giving up — usually transient;
        //   (b) NEVER persist an empty assistant message (content null +
        //       no tool_calls). That row is a poison pill: replayed on the
        //       next turn it makes the model echo the emptiness, which is
        //       what made every "go on" re-hit the same dead end.
        const isEmptyRound = assistantContent.trim() === '' && reconstructedToolCalls.length === 0
        if (isEmptyRound && round > 0 && emptyRoundRetries < MAX_EMPTY_ROUND_RETRIES) {
          emptyRoundRetries++
          console.warn(
            `[chat] #206 empty round ${round} after tool call (model=${model}, finish=${finishReason}) — retrying ${emptyRoundRetries}/${MAX_EMPTY_ROUND_RETRIES}`,
          )
          round-- // redo this round index on the next loop iteration
          continue
        }

        const assistantMsg: ORMessage = {
          role: 'assistant',
          content: assistantContent || null,
          ...(reconstructedToolCalls.length
            ? { tool_calls: reconstructedToolCalls }
            : {}),
        }
        // #206 — only persist/keep a message that actually carries
        // something (text or tool calls). Empty rounds are dropped so
        // they can't poison the conversation history.
        if (!isEmptyRound) {
          conversation.push(assistantMsg)
          newMessages.push(assistantMsg)
          emit('assistant_end', { round, hasToolCalls: reconstructedToolCalls.length > 0 })
          await persistInline(assistantMsg, roundUsage ?? undefined)
        } else {
          // Persistently empty even after the retry — record WHY for
          // triage (#206/#204 diagnostic discipline). The tail-fallback
          // below surfaces a user message; this is the server-side why.
          turnIncompleteReason = `empty model response after ${round} round(s)/tool call(s) (model=${model}, finish=${finishReason ?? 'none'})`
          console.warn(`[chat] #206 turn incomplete — ${turnIncompleteReason}`)
        }

        if (finishReason === 'stop' || reconstructedToolCalls.length === 0) break

        // #116: was `choice.message.tool_calls` — that variable
        // was a leftover from the pre-streaming code path and
        // crashed at runtime ("choice is not defined") whenever
        // the model returned tool calls. Iterate the
        // reconstructed list we built above from the SSE
        // accumulation.
        for (const tc of reconstructedToolCalls) {
          // Per-tool narration phase (#103). Reuses the same display-
          // name mapping the client-side live-status used in #96.
          phase(toolPhaseLabel(tc.function.name, tc.function.arguments))
          const toolName = tc.function.name
          let toolResult
          if (infraStopReason) {
            // Turn-wide infra circuit (#102). Every subsequent tool
            // call short-circuits with the same hard stop message
            // until the AI ends the turn with a text response.
            toolResult = {
              ok: false,
              error_type: 'circuit_open' as const,
              error: infraStopReason,
              user_facing_hint:
                'The database is throttled. Tap the Retry button at the top, or try again in a few minutes.',
            }
          } else if (blockedCategories.has(toolCategoryForRejectionCap(toolName))) {
            // Per-category guardrail circuit (#98 → #130). Same shape
            // as the infra circuit above but specific to a write
            // category (save / update / delete). Category-keyed so the
            // AI can't escape by switching between singular and bulk
            // variants of the same write.
            const cat = toolCategoryForRejectionCap(toolName)
            toolResult = {
              ok: false,
              error_type: 'guardrail_rejected' as const,
              error: `BLOCKED (server guardrail #98/#130): the "${cat}" category has hit the rejection limit (${REJECTION_LIMIT}) for this turn. Do NOT call ${toolName} or any sibling tool in that category (save_food_entry / save_food_entries / update_food_entry / update_food_entries / delete_food_entry / delete_food_entries map to the same category). Stop attempting writes. Ask the user a focused follow-up that names the specific items you wanted to act on — e.g. "Quick check: want me to log just the fritter, or both the fritter and the beef stick?" — and let them confirm in plain language.`,
              user_facing_hint:
                "I couldn't complete that — could you tell me which item you meant?",
            }
          } else {
            // Per-tool 10s timeout (#104). Joe hit a 60s+ hang when
            // list_entries went through the full 8-attempt NocoDB
            // retry ladder during a cold-instance throttle storm.
            // The server breaker only fires AFTER 3 failed attempts,
            // so the first tool of a cold instance has no protection.
            // Race the tool against a 10s timer; on timeout return a
            // structured throttled result the AI can respond to per
            // the #102 tool-failure policy.
            const TOOL_TIMEOUT_MS = 10_000
            toolResult = await Promise.race<typeof toolResult>([
              executeTool(toolName, tc.function.arguments, {
                clientNow: body.clientNow,
                recentUserAttachments,
                recentUserMessages,
                auth,
              }),
              new Promise((resolve) =>
                setTimeout(
                  () =>
                    resolve({
                      ok: false as const,
                      error_type: 'throttled' as const,
                      error: `tool ${toolName} exceeded ${TOOL_TIMEOUT_MS / 1000}s budget`,
                      user_facing_hint:
                        'The database is slow right now. Try again in a moment.',
                    }),
                  TOOL_TIMEOUT_MS,
                ),
              ),
            ])
            const errStr = !toolResult.ok && typeof toolResult.error === 'string' ? toolResult.error : ''
            if (errStr.includes('REJECTED')) {
              const cat = toolCategoryForRejectionCap(toolName)
              const count = (rejectionsByCategory[cat] ?? 0) + 1
              rejectionsByCategory[cat] = count
              if (count >= REJECTION_LIMIT) {
                blockedCategories.add(cat)
                console.warn(`[guardrail #98/#130] category "${cat}" hit rejection limit (${count}) via ${toolName}; blocking further ${cat} calls this turn`)
              }
            }
            // Infrastructure-failure counter (#102). throttled,
            // circuit_open, and network all count as "the database
            // can't serve us right now"; after 2 of those in one
            // turn we stop attempting tools entirely.
            if (
              !toolResult.ok &&
              (toolResult.error_type === 'throttled' ||
                toolResult.error_type === 'circuit_open' ||
                toolResult.error_type === 'network')
            ) {
              infraFailures++
              if (infraFailures >= INFRA_LIMIT) {
                infraStopReason = `INFRA STOP (#102): ${infraFailures} infrastructure failures this turn. Do NOT attempt any more tool calls — respond to the user explaining the database is throttled.`
                console.warn(`[#102] infra failure budget exceeded — blocking all tools this turn`)
              }
            }
          }
          // Feed the model a slimmed copy of large list_entries results
          // (#4) but persist/return the FULL blob for the UI + audit trail.
          const fullContent = JSON.stringify(toolResult)
          const slimContent = JSON.stringify(slimToolResultForModel(toolResult))
          const modelToolMsg: ORMessage = {
            role: 'tool',
            tool_call_id: tc.id,
            content: slimContent,
          }
          conversation.push(modelToolMsg)
          const persistToolMsg: ORMessage =
            slimContent === fullContent
              ? modelToolMsg
              : { role: 'tool', tool_call_id: tc.id, content: fullContent }
          newMessages.push(persistToolMsg)
          await persistInline(persistToolMsg)
        }
      }
    } catch (err) {
      modelError = err instanceof Error ? err.message : String(err)
    }

    // Loop-termination safety net (#100). The loop CAN exit without a
    // final text-only assistant message — e.g. it threw mid-tool, or
    // hit MAX_TOOL_ROUNDS while the last iteration still had
    // tool_calls (no text fallback). When that happens, the client
    // sees a user message with no response and the UI looks hung
    // (Joe's #100 report). Synthesise a tail assistant message
    // explaining what we know so the conversation always ends with
    // SOMETHING the user can read.
    const tail = newMessages[newMessages.length - 1]
    const tailIsAssistantText =
      tail?.role === 'assistant' &&
      typeof tail.content === 'string' &&
      tail.content.trim().length > 0 &&
      !(tail.tool_calls && tail.tool_calls.length > 0)
    // #127 — multi-turn task continuation on soft-timeout. When the
    // watchdog fired we DON'T treat this as a flat error — instead
    // we synthesise an assistant message that:
    //   1. Summarises what got done (which tools succeeded)
    //   2. Offers a 'continue' handoff so the next turn picks up
    //      where we left off (the AI re-reads tool history; no
    //      server-side state needed beyond the persisted messages)
    // The client renders a "Continue" button on bubbles flagged
    // with the matching partialContinuation marker (see below).
    // #146 — narrow continuationInfo so it only fires when the turn
    // actually has unfinished work. The previous logic set it any
    // time softTimedOut was true, which mis-triggered the auto-
    // continue chain on turns where the AI had ALREADY produced a
    // visible final response and the watchdog just happened to fire
    // at the tail end (long save chains routinely land at ~55-58s).
    // Once auto-continue started churning on a "done" turn, the
    // 120s client pending-watchdog tripped 1-2 minutes later and
    // surfaced "That took longer than expected. Your last message
    // may still be on the server — refresh and check, or try again."
    // even though the response was already on screen. Joe's
    // recurring false-positive bug report (#146).
    //
    // Now: skip continuation when tailIsAssistantText (the AI did
    // produce a final user-facing text response). The user got
    // their answer; the continuation would just churn.
    const continuationInfo = softTimedOut && !tailIsAssistantText
      ? summarizeCompletedWork(newMessages)
      : null

    if (!tailIsAssistantText) {
      // #116 — never leak raw JS errors ("X is not defined",
      // "Cannot read properties of undefined", etc.) into the
      // user-facing fallback. Those should look like a bug, not
      // a chat message. Use the friendly sanitiser below and
      // log the raw error for triage.
      //
      // #134/#127 — soft-timeout gets its own user-facing wording
      // that summarises completed work + offers a continuation.
      // No banner; the message itself IS the surface.
      const fallbackContent = continuationInfo
        ? `${continuationInfo.summary} That hit the per-turn time budget — continuing automatically.`
        : modelError
          ? `Something went wrong on my end — ${friendlyifyModelError(modelError)} Your message is saved; try again in a moment.`
          // #206 — DROP the "say 'go on'" copy. That magic word was bad
          // UX (Joe: "I don't want to have to prompt anything to tell it
          // to continue") and didn't reliably resume. The server already
          // retries an empty post-tool round (#206); if a turn still ends
          // with no reply, surface a clean, honest message and let the
          // user resend naturally. True invisible auto-resume (server
          // backoff retries + client reconnect/resume) is the
          // feat/server-side-turn-resilience overhaul.
          : `I couldn't finish that one — your message is saved. Please send it again.`
      const fallback: ORMessage = { role: 'assistant', content: fallbackContent }
      conversation.push(fallback)
      newMessages.push(fallback)
      // #128 — DO NOT persist the synthesised continuation handoff
      // bubble. The client auto-fires "Continue." on receipt (up to
      // MAX_AUTO_CONTINUE) and filters this bubble from the render,
      // so persisting it would leave a stale "continuing
      // automatically" prompt in chat history that doesn't reflect
      // what happened. Tool calls + results ARE persisted via
      // persistInline above, so the AI's next-turn conversation
      // history can reconstruct partial state from those.
      //
      // True-failure fallbacks (modelError without continuationInfo)
      // still get persisted — the user needs to see those errors in
      // history if they come back later.
      if (!continuationInfo) await persistInline(fallback)
    }

    // Rewrite throttle errors with a user-friendly message (#99). The
    // retry layer + write semaphore should absorb most 429s, but if
    // one still surfaces (sustained server-side throttle, multi-
    // instance burst) we don't want the red banner to read "NocoDB
    // list 429: ThrottlerException: Too Many Requests" — that's
    // intimidating and unactionable. Collapse all throttle variants
    // to one clean phrasing. The raw error is still in logs and the
    // auto-bug for triage.
    const friendlyPersistError = persistErrors.length
      ? persistErrors.some((e) => /429|throttler|too many requests/i.test(e))
        ? 'Hit a rate limit — please try again in a moment.'
        : persistErrors.join('; ')
      : undefined
    // #134 — soft-timeout substitution. When the watchdog aborted
    // the OR stream, modelError is some flavour of "AbortError:
    // aborted" / "TimeoutError" — useless to the user.
    //
    // #127 — soft-timeout no longer surfaces as modelError at all.
    // The synthesised assistant message above is the user-facing
    // surface, and the client uses partialContinuation (below) to
    // render the Continue button. modelError is reserved for true
    // failures — leaving it set here would re-trigger the red
    // banner on top of the helpful continuation message.
    // #203 — multimodal-aware modelError, mirroring the outer-catch
    // path. A masked JS-shaped stream failure on a >1-image turn
    // becomes the "send one photo at a time" hint, and we carry the
    // raw error as modelErrorDiagnostic for the client auto-report.
    let friendlyModelError: string | undefined
    let modelErrorDiagnostic: string | undefined
    if (softTimedOut || !modelError) {
      friendlyModelError = softTimedOut ? undefined : modelError
    } else if (/429|throttler|too many requests/i.test(modelError)) {
      friendlyModelError = 'Hit a rate limit — please try again in a moment.'
    } else {
      const desc = describeModelFailure(modelError, { imageCount: imageParts })
      friendlyModelError = desc.message
      modelErrorDiagnostic = desc.diagnostic
    }

    // perf/model-routing-tiered — per-turn cost log (A/B counter) +
    // surface the routed model in the response metadata. modelUsed is
    // NOT shown to the user; the client logs it / shows it in the
    // dev HUD and attaches it to the auto-bug diagnostic on errors.
    const chatFunction = classifyFunction({ imageCount: imageParts, toolCallsFired: anyToolCallFired })
    const turnCostUsd = estimateTurnCostUsd(
      model,
      turnInputTokens,
      turnOutputTokens,
      turnCachedTokens,
      turnCacheCreationTokens,
    )
    console.log(
      `[chat] turn cost ~$${turnCostUsd.toFixed(4)} (tier=${selectedTier} model=${model} fn=${chatFunction} input=${turnInputTokens} output=${turnOutputTokens} cached=${turnCachedTokens} cacheWrite=${turnCacheCreationTokens})`,
    )

    emit('final', {
      newMessages,
      modelUsed: model,
      modelTier: selectedTier,
      chatFunction,
      ...(userImagesUploaded ? { userMessage: userRewritten } : {}),
      ...(friendlyModelError ? { modelError: friendlyModelError } : {}),
      // perf/model-routing-tiered — prefix the masked-error diagnostic
      // with the routed model so triage knows which tier failed.
      ...(modelErrorDiagnostic
        ? { modelErrorDiagnostic: `[model=${model}] ${modelErrorDiagnostic}` }
        : {}),
      // #206 — why a turn ended without a real reply (empty model response
      // after a tool call). Non-user-facing; the client files it to the
      // bug log so these become diagnosable instead of opaque.
      ...(turnIncompleteReason ? { turnIncompleteReason: `[model=${model}] ${turnIncompleteReason}` } : {}),
      ...(friendlyPersistError ? { persistError: friendlyPersistError } : {}),
      // #127 — flag the trailing assistant bubble for the Continue
      // button. completedToolCount lets the client decide whether
      // to soft-report the timeout (count>0 means real work landed,
      // worth distinguishing from a turn that did nothing).
      ...(continuationInfo
        ? {
            partialContinuation: {
              completedToolCount: continuationInfo.toolCount,
              completedSummary: continuationInfo.summary,
            },
          }
        : {}),
    })
    endStream()
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : String(err)
    // Same friendly remap for the catch-all error path (#99 +
    // #116). Throttle gets one message; raw JS errors get a
    // different one; everything else passes through.
    //
    // #134 — when the soft watchdog aborted the OR stream the
    // inner for-await throws an AbortError. We surface a
    // dedicated soft-timeout message instead of the raw
    // "AbortError: aborted" string so the user sees a sentence
    // they can act on. The retry/cancel UX is the same as any
    // other soft model error.
    let message: string
    // #203 — when we mask a JS-shaped throw, carry the raw error as a
    // non-user-facing diagnostic so the client's auto-bug report
    // (DevNote) captures what actually broke instead of just the
    // generic line. Stays undefined for the clean throttle/timeout
    // branches, which are already actionable.
    let diagnostic: string | undefined
    if (softTimedOut || /aborted|timeout/i.test(rawMessage)) {
      message =
        'That turn took too long and was cut short. Your message is saved — try again, or break it into smaller asks (e.g. one photo at a time).'
    } else if (/429|throttler|too many requests/i.test(rawMessage)) {
      message = 'Hit a rate limit — please try again in a moment.'
    } else {
      // #203 — multimodal-aware: a generic masked failure on a turn
      // that carried >1 image becomes "send one photo at a time".
      const desc = describeModelFailure(rawMessage, { imageCount: imageParts })
      message = desc.message
      diagnostic = desc.diagnostic
    }
    // #134 — if we already emitted a final earlier (which happens
    // when the watchdog fires before the catch), don't downgrade
    // to an error event. Just close the stream cleanly.
    if (!finalEmitted) emit('error', { message, ...(diagnostic ? { diagnostic } : {}) })
    endStream()
  } finally {
    // Always clear the watchdog and release the AbortController so
    // a fast-path response doesn't leave an in-flight timer behind.
    clearTimeout(watchdogTimer)
    if (!orAbort.signal.aborted) orAbort.abort(new DOMException('chat: handler returned', 'AbortError'))
  }
}
