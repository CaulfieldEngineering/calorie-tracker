import { describe, it, expect } from 'vitest'
import {
  selectModelTier,
  TIER_MODELS,
  MODEL_PRICES,
  HEAVY_CONTEXT_THRESHOLD_TOKENS,
  estimateTokensFromChars,
  estimateTurnCostUsd,
  modelForTier,
  tierForModel,
  isModelTier,
  classifyFunction,
  priceForModel,
} from './model-router'

describe('selectModelTier (provider-mix)', () => {
  it('plain text turn → tier1_chat (the cheap default)', () => {
    expect(selectModelTier({ imageCount: 0, estimatedInputTokens: 5_000 })).toBe('tier1_chat')
  })

  it('any image on the current message → tier2_vision', () => {
    expect(selectModelTier({ imageCount: 1, estimatedInputTokens: 5_000 })).toBe('tier2_vision')
    expect(selectModelTier({ imageCount: 3, estimatedInputTokens: 5_000 })).toBe('tier2_vision')
  })

  it('heavy context (> 50K tokens), no image → tier3_agentic', () => {
    expect(
      selectModelTier({ imageCount: 0, estimatedInputTokens: HEAVY_CONTEXT_THRESHOLD_TOKENS + 1 }),
    ).toBe('tier3_agentic')
  })

  it('exactly at the threshold is NOT yet tier3 (strictly greater)', () => {
    expect(
      selectModelTier({ imageCount: 0, estimatedInputTokens: HEAVY_CONTEXT_THRESHOLD_TOKENS }),
    ).toBe('tier1_chat')
  })

  it('image beats heavy-context — vision wins over agentic', () => {
    expect(selectModelTier({ imageCount: 2, estimatedInputTokens: 200_000 })).toBe('tier2_vision')
  })

  it('explicit override wins over every heuristic', () => {
    expect(
      selectModelTier({ imageCount: 3, estimatedInputTokens: 200_000, overrideTier: 'tier1_chat' }),
    ).toBe('tier1_chat')
  })

  it('ignores a bogus override and falls back to the heuristic', () => {
    expect(
      // @ts-expect-error — intentionally invalid tier
      selectModelTier({ imageCount: 0, estimatedInputTokens: 0, overrideTier: 'haiku' }),
    ).toBe('tier1_chat')
  })
})

describe('TIER_MODELS — the single editable config (provider-mixed, OpenRouter IDs verified)', () => {
  it('maps tiers to the chosen cross-provider models', () => {
    // #206 — Tier 1 reverted to Haiku (Gemini Flash multi-round
    // empty-after-tool regression). Gemini stays priced for re-introduction.
    expect(TIER_MODELS.tier1_chat).toBe('anthropic/claude-haiku-4.5')
    expect(TIER_MODELS.tier2_vision).toBe('anthropic/claude-sonnet-4.6')
    expect(TIER_MODELS.tier3_agentic).toBe('anthropic/claude-opus-4.7')
  })

  it('every configured tier model has a price entry (cost tracker prerequisite)', () => {
    for (const tier of Object.keys(TIER_MODELS) as Array<keyof typeof TIER_MODELS>) {
      expect(MODEL_PRICES[TIER_MODELS[tier]]).toBeDefined()
    }
  })

  it('modelForTier / tierForModel round-trip', () => {
    expect(modelForTier('tier1_chat')).toBe('anthropic/claude-haiku-4.5')
    expect(tierForModel('anthropic/claude-haiku-4.5')).toBe('tier1_chat')
    expect(tierForModel('anthropic/claude-opus-4.7')).toBe('tier3_agentic')
    // Gemini is priced but no longer a configured tier (#206 revert).
    expect(tierForModel('google/gemini-2.5-flash')).toBeNull()
    expect(tierForModel('openai/gpt-4o')).toBeNull()
  })

  it('isModelTier guards the override input', () => {
    expect(isModelTier('tier1_chat')).toBe(true)
    expect(isModelTier('tier3_agentic')).toBe(true)
    expect(isModelTier('haiku')).toBe(false)
    expect(isModelTier(undefined)).toBe(false)
  })
})

describe('cost-tracking math is keyed by MODEL (so a tier can swap providers)', () => {
  it('prices Gemini Flash correctly (still a priced model for re-introduction)', () => {
    // 12K in + 800 out on Gemini Flash → 12000/1e6*0.30 + 800/1e6*2.50
    expect(estimateTurnCostUsd('google/gemini-2.5-flash', 12_000, 800)).toBeCloseTo(0.0056, 6)
  })

  it('the Tier-1 default (Haiku) is far cheaper than the same turn on Sonnet', () => {
    const haiku = estimateTurnCostUsd('anthropic/claude-haiku-4.5', 12_000, 800)
    const sonnet = estimateTurnCostUsd('anthropic/claude-sonnet-4.6', 12_000, 800)
    expect(haiku).toBeLessThan(sonnet)
    expect(sonnet / haiku).toBeGreaterThan(2.5) // ~3x cheaper at this shape
  })

  it('matches response.usage at the per-model rate', () => {
    // 10K in + 2K out on Opus 4.7 → 10000/1e6*5 + 2000/1e6*25 = $0.10
    expect(estimateTurnCostUsd('anthropic/claude-opus-4.7', 10_000, 2_000)).toBeCloseTo(0.1, 6)
  })

  it('unpriced model → $0 (logged, never throws)', () => {
    expect(estimateTurnCostUsd('some/unknown-model', 10_000, 2_000)).toBe(0)
    expect(priceForModel('some/unknown-model')).toEqual({ inputPerMTok: 0, outputPerMTok: 0 })
  })

  it('clamps negative token counts to 0', () => {
    expect(estimateTurnCostUsd('google/gemini-2.5-flash', -100, -100)).toBe(0)
  })
})

describe('classifyFunction (cost-tracker `function` dimension)', () => {
  it('image → photo_analysis (even if tools also fired)', () => {
    expect(classifyFunction({ imageCount: 1, toolCallsFired: true })).toBe('photo_analysis')
  })
  it('no image but a tool fired → agentic', () => {
    expect(classifyFunction({ imageCount: 0, toolCallsFired: true })).toBe('agentic')
  })
  it('plain text, no tools → chat', () => {
    expect(classifyFunction({ imageCount: 0, toolCallsFired: false })).toBe('chat')
  })
})

describe('estimateTokensFromChars', () => {
  it('~3.5 chars per token', () => {
    expect(estimateTokensFromChars(3500)).toBe(1000)
    expect(estimateTokensFromChars(0)).toBe(0)
    expect(estimateTokensFromChars(-5)).toBe(0)
  })
})
