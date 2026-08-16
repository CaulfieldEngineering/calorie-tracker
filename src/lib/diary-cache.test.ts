import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { FoodEntry, ToolResult } from './types'
import {
  ENTRIES_CHANGED_EVENT,
  mergeIntoCache,
  seedCacheFromToolResult,
  writeEntryCache,
} from './diary-cache'

/**
 * The `detail.days` payload on ct:entries-changed is what tells the Apple
 * Health sync which days to reconcile. Getting it wrong is silent — meals
 * quietly stop reaching HealthKit — so the contract is pinned here.
 *
 * Times are midday UTC so the local-day mapping is stable whatever timezone
 * the test runner is in.
 */

function entry(over: Partial<FoodEntry> = {}): FoodEntry {
  return {
    Id: 1,
    DateTime: '2026-06-12 12:00:00+00:00',
    Meal: 'lunch',
    Description: 'test',
    Calories: 400,
    Protein_g: 20,
    Carbs_g: 30,
    Fat_g: 10,
    AI_Confidence: 'high',
    ...over,
  } as FoodEntry
}

let captured: Array<string[] | undefined>
let listener: (e: Event) => void

beforeEach(() => {
  localStorage.clear()
  captured = []
  listener = (e: Event) => {
    const detail = (e as CustomEvent).detail as { days?: string[] } | undefined
    captured.push(detail?.days)
  }
  window.addEventListener(ENTRIES_CHANGED_EVENT, listener)
})

afterEach(() => {
  window.removeEventListener(ENTRIES_CHANGED_EVENT, listener)
  vi.restoreAllMocks()
})

/** Days reported by the most recent change event. */
function lastDays(): string[] | undefined {
  return captured[captured.length - 1]
}

describe('entries-changed day signalling', () => {
  it('reports no days for a plain cache refresh', () => {
    // A Diary fetch rewrites the cache without anything having changed.
    // Treating that as a mutation would push to HealthKit on every page view.
    writeEntryCache([entry()], '2026-06-12', '2026-06-12')
    expect(lastDays()).toBeUndefined()
  })

  it('reports the day when a meal is logged', () => {
    mergeIntoCache({ kind: 'upsert', rows: [entry()] })
    expect(lastDays()).toEqual(['2026-06-12'])
  })

  it('reports both days when an edit moves a meal to another day', () => {
    mergeIntoCache({ kind: 'upsert', rows: [entry()] })
    mergeIntoCache({
      kind: 'upsert',
      rows: [entry({ DateTime: '2026-06-15 12:00:00+00:00' })],
    })
    // Without the old day, the meal would linger in Apple Health on Jun 12.
    expect(lastDays()?.sort()).toEqual(['2026-06-12', '2026-06-15'])
  })

  it('reports the day a deleted meal came from', () => {
    mergeIntoCache({ kind: 'upsert', rows: [entry()] })
    mergeIntoCache({ kind: 'remove', ids: [1] })
    expect(lastDays()).toEqual(['2026-06-12'])
  })

  it('reports the day of a deleted meal the cache never held', () => {
    // Deleting an entry from a day outside the cached window: only the
    // caller's snapshot knows which day lost it.
    mergeIntoCache({ kind: 'upsert', rows: [entry({ Id: 9 })] })
    mergeIntoCache({
      kind: 'remove',
      ids: [77],
      alsoChanged: [entry({ Id: 77, DateTime: '2026-03-01 12:00:00+00:00' })],
    })
    expect(lastDays()).toEqual(['2026-03-01'])
  })

  it('stays quiet for list_entries, which is a read', () => {
    seedCacheFromToolResult('list_entries', { ok: true, entries: [entry()] } as ToolResult)
    expect(lastDays()).toBeUndefined()
  })
})

describe('seedCacheFromToolResult day signalling', () => {
  it('flags the day for a saved meal', () => {
    seedCacheFromToolResult('save_food_entry', { ok: true, entry: entry() } as ToolResult)
    expect(lastDays()).toEqual(['2026-06-12'])
  })

  it('flags both days for an update that re-times a meal', () => {
    seedCacheFromToolResult('update_food_entry', {
      ok: true,
      entry: entry({ DateTime: '2026-06-20 12:00:00+00:00' }),
      before: entry({ DateTime: '2026-06-12 12:00:00+00:00' }),
    } as ToolResult)
    expect(lastDays()?.sort()).toEqual(['2026-06-12', '2026-06-20'])
  })

  it('flags the day for a deleted meal', () => {
    seedCacheFromToolResult('delete_food_entry', { ok: true, before: entry() } as ToolResult)
    expect(lastDays()).toEqual(['2026-06-12'])
  })

  it('flags every day touched by a batch delete', () => {
    seedCacheFromToolResult('delete_food_entries', {
      ok: true,
      before_many: [entry({ Id: 1 }), entry({ Id: 2, DateTime: '2026-06-14 12:00:00+00:00' })],
    } as ToolResult)
    expect(lastDays()?.sort()).toEqual(['2026-06-12', '2026-06-14'])
  })

  it('emits nothing for a failed tool call', () => {
    seedCacheFromToolResult('save_food_entry', { ok: false, entry: entry() } as ToolResult)
    expect(captured).toHaveLength(0)
  })
})

describe('cache contents still behave', () => {
  it('removes the row from the cache as well as signalling', () => {
    // Regression guard: the Diary's manual delete used to update only React
    // state, leaving the deleted meal in the cache (and in the widget totals).
    mergeIntoCache({ kind: 'upsert', rows: [entry({ Id: 1 }), entry({ Id: 2 })] })
    mergeIntoCache({ kind: 'remove', ids: [1] })
    const raw = localStorage.getItem('diary.entries.lastGood')
    const rows = JSON.parse(raw ?? '{}').rows as FoodEntry[]
    expect(rows.map((r) => r.Id)).toEqual([2])
  })
})
