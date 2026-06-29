import { describe, it, expect } from 'vitest'
import {
  MAX_TURN_DURATION_MS,
  MAX_TURN_DURATION_S,
  SOFT_TIMEOUT_OFFSET_MS,
  SOFT_TIMEOUT_MS,
  MAX_TOOL_ROUNDS,
  MAX_CONSECUTIVE_ASSISTANTS,
} from './turn-limits'

describe('turn-limits — single-knob duration config (feat/server-side-turn-resilience)', () => {
  it('soft timeout is DERIVED below the hard ceiling (not hardcoded)', () => {
    expect(SOFT_TIMEOUT_MS).toBe(MAX_TURN_DURATION_MS - SOFT_TIMEOUT_OFFSET_MS)
    expect(SOFT_TIMEOUT_MS).toBeLessThan(MAX_TURN_DURATION_MS)
  })

  it('maxDuration seconds derives from the ms knob', () => {
    expect(MAX_TURN_DURATION_S).toBe(Math.floor(MAX_TURN_DURATION_MS / 1000))
  })

  it('current value is the Hobby 60s ceiling (flip to 300_000 for Pro)', () => {
    expect(MAX_TURN_DURATION_MS).toBe(60_000)
    expect(MAX_TURN_DURATION_S).toBe(60)
  })

  it('THE INVARIANT: runaway guard stays ABOVE the tool-round cap', () => {
    // A single legit long turn persists one assistant row per round, so
    // MAX_CONSECUTIVE_ASSISTANTS must exceed MAX_TOOL_ROUNDS or the guard
    // would falsely trip on the next auto-continue and abort a healthy
    // long turn. (This is exactly the interaction that raising the
    // round cap 8→25 would have broken.)
    expect(MAX_CONSECUTIVE_ASSISTANTS).toBeGreaterThan(MAX_TOOL_ROUNDS)
  })

  it('tool-round cap raised to 25 for agentic turns', () => {
    expect(MAX_TOOL_ROUNDS).toBe(25)
  })

  it('soft timeout leaves SIGTERM headroom at any maxDuration', () => {
    expect(MAX_TURN_DURATION_MS - SOFT_TIMEOUT_MS).toBe(SOFT_TIMEOUT_OFFSET_MS)
    expect(SOFT_TIMEOUT_OFFSET_MS).toBeGreaterThanOrEqual(5_000)
  })
})
