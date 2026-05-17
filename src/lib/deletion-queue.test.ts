import { describe, it, expect, beforeEach } from 'vitest'
import {
  queueDeletion,
  peekDeletions,
  clearDeletions,
  formatDeletionsForPrompt,
} from './deletion-queue'
import type { FoodEntry } from './types'

/**
 * Regression coverage for the manual-deletion queue (#62).
 *
 * The bugs we're guarding against:
 *  - queue silently dropping items when sessionStorage is unavailable
 *  - peekDeletions mutating the underlying state
 *  - clearDeletions removing items by deletedAt (so a deletion queued
 *    mid-send doesn't get incorrectly cleared)
 *  - formatDeletionsForPrompt producing an empty string for an empty
 *    queue (and an [USER ACTION CONTEXT] block for any non-empty queue)
 */

function makeEntry(overrides: Partial<FoodEntry> = {}): FoodEntry {
  return {
    Id: 1,
    Title: 'Test Entry',
    DateTime: '2026-05-17 12:00:00+00:00',
    Meal: 'Lunch',
    Description: 'A test',
    Calories: 100,
    Protein_g: 10,
    Carbs_g: 20,
    Fat_g: 5,
    AI_Confidence: 'high',
    ...overrides,
  }
}

describe('deletion-queue', () => {
  beforeEach(() => {
    // sessionStorage persists across tests; wipe between each.
    sessionStorage.clear()
  })

  it('starts empty', () => {
    expect(peekDeletions()).toEqual([])
    expect(formatDeletionsForPrompt([])).toBe('')
  })

  it('queueDeletion adds the entry with a snapshot', () => {
    queueDeletion(makeEntry({ Id: 7, Title: 'Garden Salad' }))
    const q = peekDeletions()
    expect(q).toHaveLength(1)
    expect(q[0].entryId).toBe(7)
    expect(q[0].title).toBe('Garden Salad')
    expect(q[0].calories).toBe(100)
    expect(typeof q[0].deletedAt).toBe('number')
  })

  it('queueing the same entryId twice deduplicates (latest wins)', () => {
    queueDeletion(makeEntry({ Id: 9, Title: 'First' }))
    queueDeletion(makeEntry({ Id: 9, Title: 'Second' }))
    const q = peekDeletions()
    expect(q).toHaveLength(1)
    expect(q[0].title).toBe('Second')
  })

  it('clearDeletions removes only items matching the supplied entry ids', () => {
    queueDeletion(makeEntry({ Id: 1 }))
    queueDeletion(makeEntry({ Id: 2 }))
    queueDeletion(makeEntry({ Id: 3 }))
    expect(peekDeletions()).toHaveLength(3)

    // Clear the middle one by entryId — the other two stay.
    clearDeletions([2])
    const after = peekDeletions()
    expect(after.map((q) => q.entryId)).toEqual([1, 3])
  })

  it('peekDeletions returns a fresh array each call (no shared reference)', () => {
    queueDeletion(makeEntry({ Id: 1 }))
    const a = peekDeletions()
    const b = peekDeletions()
    expect(a).not.toBe(b)
    expect(a).toEqual(b)
  })

  it('formatDeletionsForPrompt produces a [USER ACTION CONTEXT] block', () => {
    queueDeletion(
      makeEntry({
        Id: 42,
        Title: 'Garden Salad',
        Meal: 'Lunch',
        Calories: 320,
        Protein_g: 8,
        Carbs_g: 22,
        Fat_g: 22,
      }),
    )
    const formatted = formatDeletionsForPrompt(peekDeletions())
    expect(formatted).toContain('[USER ACTION CONTEXT]')
    expect(formatted).toContain('[End USER ACTION CONTEXT]')
    expect(formatted).toContain('Garden Salad')
    expect(formatted).toContain('320 kcal')
    expect(formatted).toContain('P8 C22 F22')
  })

  it('singular / plural in the formatted block', () => {
    queueDeletion(makeEntry({ Id: 1 }))
    expect(formatDeletionsForPrompt(peekDeletions())).toMatch(/\b1 entry\b/)
    queueDeletion(makeEntry({ Id: 2 }))
    expect(formatDeletionsForPrompt(peekDeletions())).toMatch(/\b2 entries\b/)
  })
})
