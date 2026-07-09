/**
 * Tiered model router — provider-mixed (perf/model-routing-provider-mix).
 *
 * Picks a model per chat turn to cut token cost without a user-facing
 * picker (Joe: "smart blend … doesn't even have to be Anthropic only").
 * Models are chosen by cost/quality fit across providers, all via
 * OpenRouter; IDs + pricing were verified against the live OpenRouter
 * `/api/v1/models` catalog AND a streaming tool-call smoke test before
 * shipping.
 *
 * ── THE SINGLE EDITABLE CONFIG ────────────────────────────────────────
 * `TIER_MODELS` is the one knob. Joe edits these OpenRouter IDs via chat
 * and ships a new build — no env vars, no user settings. Pricing for any
 * model a tier points at must exist in `MODEL_PRICES` (used by the cost
 * tracker + logs).
 *
 *   tier1_chat     google/gemini-2.5-flash    $0.30/$2.50  default; text turns
 *   tier2_vision   anthropic/claude-sonnet-4.6 $3/$15      food photos (vision)
 *   tier3_agentic  anthropic/claude-opus-4.7   $5/$25      heavy reasoning (rare)
 *
 * Rationale (see docs/model-routing-tiered.md):
 *  - Tier 1 → Gemini 2.5 Flash: ~3-4x cheaper than Haiku and very fast,
 *    strong enough for "log a banana / what's my protein / today's
 *    totals." Verified: tool-calls + streaming work through the existing
 *    pipeline; the Anthropic `cache_control` block is ignored without
 *    error (Gemini gets no prompt-cache benefit — a future cross-provider
 *    caching item). Fall back to anthropic/claude-haiku-4.5 only if Flash
 *    measurably underperforms on real CT conversations.
 *  - Tier 2 → Sonnet 4.6: known-strong on portion estimation; the prompt
 *    is tuned for it. A/B vs gemini-2.5-pro is a later experiment.
 *  - Tier 3 → Opus 4.7 (Joe's v1 pick). Opus 4.8 is available at the SAME
 *    $5/$25 if he wants the newer model; gemini-2.5-pro ($1.25/$10) is the
 *    cheaper budget A/B alternative.
 *
 * NOTE on IDs: OpenRouter uses dotted versions (`claude-sonnet-4.6`), not
 * the Anthropic-direct hyphenated form (`claude-sonnet-4-6`) the brief
 * used. The IDs below are the verified OpenRouter forms.
 */

/**
 * The one editable knob — tier → OpenRouter model ID.
 *
 * #206 — Tier 1 reverted from `google/gemini-2.5-flash` back to Haiku.
 * Gemini Flash intermittently returned an EMPTY response on the round
 * AFTER a tool call (e.g. web_search), which the loop treated as "done"
 * → the "turn didn't finish cleanly" fallback → an infinite recovery
 * loop for Joe. A single-round smoke test passed it through, but the
 * failure is in the multi-round tool flow and is intermittent. Haiku is
 * proven-reliable on Joe's multi-round tool turns and still ~3x cheaper
 * than the old Sonnet default. Re-introduce Gemini for Tier 1 only after
 * validating multi-round web_search reliability (see the loop-hardening
 * below, which makes ANY model's empty-round flakiness non-fatal).
 */
export const TIER_MODELS = {
  tier1_chat: 'anthropic/claude-haiku-4.5',
  tier2_vision: 'anthropic/claude-sonnet-4.6',
  tier3_agentic: 'anthropic/claude-opus-4.7',
} as const

export type ModelTier = keyof typeof TIER_MODELS

/**
 * Per-model OpenRouter pricing, USD per 1M tokens (verified against the
 * live catalog). Keyed by model ID — not tier — so a tier can swap
 * models without touching the cost math, and so the cost tracker can
 * price any historical row by its recorded model. Extend when a tier
 * points at a new model.
 */
export const MODEL_PRICES: Record<string, { inputPerMTok: number; outputPerMTok: number }> = {
  'google/gemini-2.5-flash': { inputPerMTok: 0.3, outputPerMTok: 2.5 },
  'google/gemini-2.5-pro': { inputPerMTok: 1.25, outputPerMTok: 10 },
  'anthropic/claude-haiku-4.5': { inputPerMTok: 1, outputPerMTok: 5 },
  'anthropic/claude-sonnet-4.6': { inputPerMTok: 3, outputPerMTok: 15 },
  'anthropic/claude-opus-4.7': { inputPerMTok: 5, outputPerMTok: 25 },
  'anthropic/claude-opus-4.8': { inputPerMTok: 5, outputPerMTok: 25 },
}

/** Default tier when the heuristic finds nothing special about a turn. */
export const DEFAULT_TIER: ModelTier = 'tier1_chat'

/** Route to the heavy-reasoning tier once estimated input crosses this. */
export const HEAVY_CONTEXT_THRESHOLD_TOKENS = 50_000

export const VALID_TIERS = Object.keys(TIER_MODELS) as ModelTier[]

export function isModelTier(value: unknown): value is ModelTier {
  return typeof value === 'string' && (VALID_TIERS as string[]).includes(value)
}

/** Resolve a tier to its configured OpenRouter model ID. */
export function modelForTier(tier: ModelTier): string {
  return TIER_MODELS[tier]
}

/** Reverse lookup: which tier is configured to use this model (or null). */
export function tierForModel(model: string): ModelTier | null {
  for (const t of VALID_TIERS) {
    if (TIER_MODELS[t] === model) return t
  }
  return null
}

/**
 * First-pass heuristic router (the simple, ship-first version). Order:
 *   1. explicit override (dev-only, env-gated at the call site),
 *   2. image on the current message → vision tier,
 *   3. heavy context → agentic tier,
 *   4. else → chat tier (the cheap default for the common case).
 *
 * Per-turn intent classification (a tiny Tier-1 pre-call) and mid-turn
 * escalation are deliberately a later PR — this is just the cheap shape.
 */
export function selectModelTier(opts: {
  imageCount: number
  estimatedInputTokens: number
  overrideTier?: ModelTier | null
}): ModelTier {
  if (opts.overrideTier && isModelTier(opts.overrideTier)) return opts.overrideTier
  if (opts.imageCount > 0) return 'tier2_vision'
  if (opts.estimatedInputTokens > HEAVY_CONTEXT_THRESHOLD_TOKENS) return 'tier3_agentic'
  return DEFAULT_TIER
}

/**
 * `function` dimension for the cost tracker — what the turn *did*,
 * independent of which tier ran it:
 *   photo_analysis — an image was attached,
 *   agentic        — one or more tool calls fired,
 *   chat           — plain conversation.
 */
export type ChatFunction = 'chat' | 'photo_analysis' | 'agentic'

export function classifyFunction(opts: {
  imageCount: number
  toolCallsFired: boolean
}): ChatFunction {
  if (opts.imageCount > 0) return 'photo_analysis'
  if (opts.toolCallsFired) return 'agentic'
  return 'chat'
}

/**
 * Cheap server-side token estimate (~3.5 chars/token for mixed English +
 * JSON tool payloads). Good enough for a routing threshold; NOT
 * billing-accurate. Real per-turn counts come from OpenRouter's usage
 * chunk and drive the cost log / tracker.
 */
export function estimateTokensFromChars(charCount: number): number {
  if (!Number.isFinite(charCount) || charCount <= 0) return 0
  return Math.ceil(charCount / 3.5)
}

/** Per-model rate (USD per MTok); zeros for an unpriced model (logged, not thrown). */
export function priceForModel(model: string): { inputPerMTok: number; outputPerMTok: number } {
  return MODEL_PRICES[model] ?? { inputPerMTok: 0, outputPerMTok: 0 }
}

/**
 * Anthropic prompt-cache pricing multipliers (vs base input rate).
 * Reads are 0.1x. Writes are 1.25x (5m TTL) or 2x (1h TTL); usage
 * reporting doesn't say which TTL a write used, so we price writes at
 * the 1h rate — the static tools+system prefix (the big write) is 1h.
 * Slightly overstates turns whose only write was a 5m one.
 */
export const CACHE_READ_MULTIPLIER = 0.1
export const CACHE_WRITE_MULTIPLIER = 2

/**
 * Per-turn cost estimate in USD from real OpenRouter usage + the
 * model's rate. `inputTokens` is the TOTAL prompt count as reported by
 * OpenRouter (cached reads and cache-creation writes INCLUDED — the
 * live data confirms this: input≈30K with cached≈14K on warm rounds),
 * so cached/cacheCreation are re-priced out of the base amount.
 * Token-audit-v2: the flat version overstated warm-turn cost ~1.4x.
 */
export function estimateTurnCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cachedTokens = 0,
  cacheCreationTokens = 0,
): number {
  const p = priceForModel(model)
  const input = Math.max(0, inputTokens)
  const cached = Math.min(Math.max(0, cachedTokens), input)
  const cacheWrite = Math.min(Math.max(0, cacheCreationTokens), input - cached)
  const fullRate = input - cached - cacheWrite
  const inputCost =
    ((fullRate + cached * CACHE_READ_MULTIPLIER + cacheWrite * CACHE_WRITE_MULTIPLIER) / 1e6) *
    p.inputPerMTok
  return inputCost + (Math.max(0, outputTokens) / 1e6) * p.outputPerMTok
}
