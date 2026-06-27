/**
 * Tiered model router (perf/model-routing-tiered).
 *
 * Picks a Claude tier per chat turn to cut token cost without any
 * user-facing model picker (Joe's "smart blend of affordable models …
 * wiser models for image analysis / agentic actions" ask; he approved
 * autonomous routing). All three tiers are Claude via OpenRouter; the
 * IDs and per-MTok pricing below were verified against the live
 * OpenRouter `/api/v1/models` catalog before shipping.
 *
 *   Tier 1  Haiku 4.5   default — plain-text turns                 $1 / $5
 *   Tier 2  Sonnet 4.6  vision — any image on the current message  $3 / $15
 *   Tier 3  Opus 4.8    heavy context (> 50K estimated input tok)  $5 / $25
 *
 * Tier 3 note: the task named "Opus 4.6 or 4.7 — pick the latest
 * available on OpenRouter." The latest is Opus 4.8, which OpenRouter
 * serves at the SAME $5/$25 as 4.6/4.7 — so we use 4.8.
 *
 * Deliberately the simple first-pass heuristic. Mid-turn escalation
 * (Haiku → Sonnet/Opus when a tool chain runs deep) and a Haiku
 * pre-classifier for "is this a complex agentic task?" are future
 * polish, intentionally NOT here.
 */

export type ModelTier = 'haiku' | 'sonnet' | 'opus'

export interface TierConfig {
  tier: ModelTier
  /** OpenRouter model ID. */
  model: string
  /** USD per 1M input tokens. */
  inputPerMTok: number
  /** USD per 1M output tokens. */
  outputPerMTok: number
}

export const MODEL_TIERS: Record<ModelTier, TierConfig> = {
  haiku: { tier: 'haiku', model: 'anthropic/claude-haiku-4.5', inputPerMTok: 1, outputPerMTok: 5 },
  sonnet: { tier: 'sonnet', model: 'anthropic/claude-sonnet-4.6', inputPerMTok: 3, outputPerMTok: 15 },
  opus: { tier: 'opus', model: 'anthropic/claude-opus-4.8', inputPerMTok: 5, outputPerMTok: 25 },
}

/** Default tier when the heuristic finds nothing special about a turn. */
export const DEFAULT_TIER: ModelTier = 'haiku'

/** Route to Opus once the estimated input crosses this token count. */
export const OPUS_CONTEXT_THRESHOLD_TOKENS = 50_000

export const VALID_TIERS: ModelTier[] = ['haiku', 'sonnet', 'opus']

export function isModelTier(value: unknown): value is ModelTier {
  return typeof value === 'string' && (VALID_TIERS as string[]).includes(value)
}

/**
 * First-pass heuristic router. Order matters:
 *   1. explicit override (dev-only, env-gated at the call site) wins,
 *   2. any image on the CURRENT message → Sonnet (vision quality),
 *   3. heavy context → Opus (multi-step reasoning / long history),
 *   4. otherwise → Haiku (the cheap default for the common case).
 */
export function selectModelTier(opts: {
  imageCount: number
  estimatedInputTokens: number
  overrideTier?: ModelTier | null
}): ModelTier {
  if (opts.overrideTier && isModelTier(opts.overrideTier)) return opts.overrideTier
  if (opts.imageCount > 0) return 'sonnet'
  if (opts.estimatedInputTokens > OPUS_CONTEXT_THRESHOLD_TOKENS) return 'opus'
  return DEFAULT_TIER
}

/**
 * Cheap server-side token estimate (~3.5 chars/token for mixed
 * English + JSON tool payloads). Good enough for a routing threshold;
 * deliberately NOT billing-accurate — avoids a network round-trip to a
 * token-count endpoint on every turn. Real per-turn token counts come
 * back from OpenRouter's usage chunk and drive the cost log.
 */
export function estimateTokensFromChars(charCount: number): number {
  if (!Number.isFinite(charCount) || charCount <= 0) return 0
  return Math.ceil(charCount / 3.5)
}

/** Per-turn cost estimate in USD from real OpenRouter usage + tier rates. */
export function estimateTurnCostUsd(
  tier: ModelTier,
  inputTokens: number,
  outputTokens: number,
): number {
  const cfg = MODEL_TIERS[tier]
  return (
    (Math.max(0, inputTokens) / 1e6) * cfg.inputPerMTok +
    (Math.max(0, outputTokens) / 1e6) * cfg.outputPerMTok
  )
}

/** Map an OpenRouter model ID back to its tier (for logging / metadata). */
export function tierForModel(model: string): ModelTier | null {
  for (const t of VALID_TIERS) {
    if (MODEL_TIERS[t].model === model) return t
  }
  return null
}
