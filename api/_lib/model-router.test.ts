import { describe, it, expect } from 'vitest'
import {
  selectModelTier,
  MODEL_TIERS,
  OPUS_CONTEXT_THRESHOLD_TOKENS,
  estimateTokensFromChars,
  estimateTurnCostUsd,
  tierForModel,
  isModelTier,
} from './model-router'

describe('selectModelTier (perf/model-routing-tiered)', () => {
  it('plain text turn → Haiku (the cheap default)', () => {
    expect(selectModelTier({ imageCount: 0, estimatedInputTokens: 5_000 })).toBe('haiku')
  })

  it('any image on the current message → Sonnet (vision)', () => {
    expect(selectModelTier({ imageCount: 1, estimatedInputTokens: 5_000 })).toBe('sonnet')
    expect(selectModelTier({ imageCount: 3, estimatedInputTokens: 5_000 })).toBe('sonnet')
  })

  it('heavy context (> 50K tokens) with no image → Opus', () => {
    expect(
      selectModelTier({ imageCount: 0, estimatedInputTokens: OPUS_CONTEXT_THRESHOLD_TOKENS + 1 }),
    ).toBe('opus')
  })

  it('exactly at the threshold is NOT yet Opus (strictly greater)', () => {
    expect(
      selectModelTier({ imageCount: 0, estimatedInputTokens: OPUS_CONTEXT_THRESHOLD_TOKENS }),
    ).toBe('haiku')
  })

  it('image beats heavy-context — vision takes priority over Opus', () => {
    // A huge multimodal turn still routes to Sonnet (the vision tier),
    // not Opus — images are the stronger signal for accuracy.
    expect(
      selectModelTier({ imageCount: 2, estimatedInputTokens: 200_000 }),
    ).toBe('sonnet')
  })

  it('explicit override wins over every heuristic', () => {
    expect(
      selectModelTier({ imageCount: 3, estimatedInputTokens: 200_000, overrideTier: 'haiku' }),
    ).toBe('haiku')
    expect(
      selectModelTier({ imageCount: 0, estimatedInputTokens: 0, overrideTier: 'opus' }),
    ).toBe('opus')
  })

  it('ignores a bogus override and falls back to the heuristic', () => {
    expect(
      // @ts-expect-error — intentionally invalid tier
      selectModelTier({ imageCount: 0, estimatedInputTokens: 0, overrideTier: 'gpt5' }),
    ).toBe('haiku')
  })
})

describe('tier model IDs + pricing (verified against OpenRouter)', () => {
  it('maps to the verified OpenRouter IDs', () => {
    expect(MODEL_TIERS.haiku.model).toBe('anthropic/claude-haiku-4.5')
    expect(MODEL_TIERS.sonnet.model).toBe('anthropic/claude-sonnet-4.6')
    expect(MODEL_TIERS.opus.model).toBe('anthropic/claude-opus-4.8')
  })

  it('carries the per-MTok rates used for cost tracking', () => {
    expect(MODEL_TIERS.haiku).toMatchObject({ inputPerMTok: 1, outputPerMTok: 5 })
    expect(MODEL_TIERS.sonnet).toMatchObject({ inputPerMTok: 3, outputPerMTok: 15 })
    expect(MODEL_TIERS.opus).toMatchObject({ inputPerMTok: 5, outputPerMTok: 25 })
  })

  it('tierForModel round-trips, and is null for unknown models', () => {
    expect(tierForModel('anthropic/claude-haiku-4.5')).toBe('haiku')
    expect(tierForModel('anthropic/claude-opus-4.8')).toBe('opus')
    expect(tierForModel('anthropic/claude-sonnet-4.6')).toBe('sonnet')
    expect(tierForModel('anthropic/claude-opus-4.1')).toBeNull()
  })

  it('isModelTier guards the override input', () => {
    expect(isModelTier('haiku')).toBe(true)
    expect(isModelTier('opus')).toBe(true)
    expect(isModelTier('gpt5')).toBe(false)
    expect(isModelTier(undefined)).toBe(false)
  })
})

describe('cost-tracking math matches response.usage', () => {
  it('estimateTurnCostUsd: per-tier rate × tokens (the A/B counter)', () => {
    // 10K input + 2K output on Haiku → 10000/1e6*$1 + 2000/1e6*$5 = $0.02
    expect(estimateTurnCostUsd('haiku', 10_000, 2_000)).toBeCloseTo(0.02, 6)
    // Same turn on Sonnet → 10000/1e6*$3 + 2000/1e6*$15 = $0.06
    expect(estimateTurnCostUsd('sonnet', 10_000, 2_000)).toBeCloseTo(0.06, 6)
    // Same turn on Opus → 10000/1e6*$5 + 2000/1e6*$25 = $0.10
    expect(estimateTurnCostUsd('opus', 10_000, 2_000)).toBeCloseTo(0.1, 6)
  })

  it('a Haiku text turn is ~3x cheaper than the same turn on Sonnet', () => {
    const haiku = estimateTurnCostUsd('haiku', 12_000, 800)
    const sonnet = estimateTurnCostUsd('sonnet', 12_000, 800)
    expect(sonnet / haiku).toBeCloseTo(3, 1)
  })

  it('clamps negative token counts to 0', () => {
    expect(estimateTurnCostUsd('haiku', -100, -100)).toBe(0)
  })
})

describe('estimateTokensFromChars', () => {
  it('~3.5 chars per token', () => {
    expect(estimateTokensFromChars(3500)).toBe(1000)
    expect(estimateTokensFromChars(0)).toBe(0)
    expect(estimateTokensFromChars(-5)).toBe(0)
  })
})
