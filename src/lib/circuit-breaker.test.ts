import { describe, it, expect, beforeEach } from 'vitest'
import {
  CircuitOpenError,
  getCircuitState,
  manualClose,
  noteFailure,
  noteSuccess,
} from './circuit-breaker'

/**
 * Regression coverage for the #101 client-side circuit breaker.
 * The breaker is module-level state, so each test resets via
 * manualClose() in beforeEach.
 */
describe('circuit-breaker', () => {
  beforeEach(() => {
    manualClose()
  })

  it('starts closed', () => {
    expect(getCircuitState().open).toBe(false)
  })

  it('non-429 failures do not open the circuit', () => {
    noteFailure(500)
    noteFailure(500)
    noteFailure(500)
    expect(getCircuitState().open).toBe(false)
  })

  it('opens after 3 consecutive 429s', () => {
    noteFailure(429)
    noteFailure(429)
    expect(getCircuitState().open).toBe(false)
    noteFailure(429)
    expect(getCircuitState().open).toBe(true)
  })

  it('success resets the counter', () => {
    noteFailure(429)
    noteFailure(429)
    noteSuccess()
    noteFailure(429)
    expect(getCircuitState().open).toBe(false)
  })

  it('manualClose force-closes an open circuit', () => {
    noteFailure(429)
    noteFailure(429)
    noteFailure(429)
    expect(getCircuitState().open).toBe(true)
    manualClose()
    expect(getCircuitState().open).toBe(false)
  })

  it('respects a longer Retry-After hint when opening', () => {
    const retryMs = 10 * 60_000 // 10 minutes, longer than the 5-min default
    noteFailure(429)
    noteFailure(429)
    noteFailure(429, retryMs)
    const state = getCircuitState()
    expect(state.open).toBe(true)
    expect(state.openUntil).toBeGreaterThan(Date.now() + 9 * 60_000)
  })

  it('CircuitOpenError carries the openUntil timestamp', () => {
    const until = Date.now() + 1234
    const err = new CircuitOpenError(until)
    expect(err.name).toBe('CircuitOpenError')
    expect(err.openUntil).toBe(until)
  })
})
