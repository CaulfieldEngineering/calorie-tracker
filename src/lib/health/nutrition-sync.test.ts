import { describe, it, expect, beforeEach } from 'vitest'
import type { FoodEntry, ToolResult } from '../types'
import {
  BACKFILL_FLOOR_DAYS,
  BACKFILL_MAX_DAYS,
  backfillDays,
  clearDirtyDays,
  DAY_LEDGER_KEY,
  DIRTY_DAYS_KEY,
  dayBounds,
  daySetHash,
  daysForEntries,
  daysForToolResult,
  entriesToSamples,
  entryContentHash,
  entryToSample,
  getDayLedger,
  getDirtyDays,
  isAutoSyncEnabled,
  isPushable,
  markDaysDirty,
  recentDays,
  recordDaySynced,
  resetDayLedger,
  setAutoSyncEnabled,
} from './nutrition-sync'

/** EDT — the timezone every date-boundary bug in this app has surfaced in. */
const EDT = -240

function entry(over: Partial<FoodEntry> = {}): FoodEntry {
  return {
    Id: 1,
    DateTime: '2026-06-12 18:30:00+00:00',
    Meal: 'dinner',
    Description: 'test',
    Calories: 500,
    Protein_g: 30,
    Carbs_g: 40,
    Fat_g: 20,
    AI_Confidence: 'high',
    ...over,
  } as FoodEntry
}

describe('entryContentHash', () => {
  it('is stable for the same nutritional content', () => {
    expect(entryContentHash(entry())).toBe(entryContentHash(entry()))
  })

  it('changes when any macro changes', () => {
    const base = entryContentHash(entry())
    expect(entryContentHash(entry({ Calories: 501 }))).not.toBe(base)
    expect(entryContentHash(entry({ Protein_g: 31 }))).not.toBe(base)
    expect(entryContentHash(entry({ Carbs_g: 41 }))).not.toBe(base)
    expect(entryContentHash(entry({ Fat_g: 21 }))).not.toBe(base)
  })

  it('changes when the entry is re-timed', () => {
    expect(entryContentHash(entry({ DateTime: '2026-06-12 19:30:00+00:00' }))).not.toBe(
      entryContentHash(entry()),
    )
  })

  it('ignores text that never reaches HealthKit', () => {
    // Rewording a meal must not churn the health record.
    expect(entryContentHash(entry({ Description: 'totally different words' }))).toBe(
      entryContentHash(entry()),
    )
  })

  it('treats null and zero macros alike', () => {
    expect(entryContentHash(entry({ Fat_g: null as unknown as number }))).toBe(
      entryContentHash(entry({ Fat_g: 0 })),
    )
  })
})

describe('isPushable', () => {
  it('accepts an entry with any single positive macro', () => {
    // Regression: the old sync filtered on calories-or-protein only, so
    // carb-only and fat-only entries never reached Apple Health at all.
    expect(isPushable(entry({ Calories: 0, Protein_g: 0, Fat_g: 0, Carbs_g: 12 }))).toBe(true)
    expect(isPushable(entry({ Calories: 0, Protein_g: 0, Carbs_g: 0, Fat_g: 9 }))).toBe(true)
    expect(isPushable(entry({ Calories: 0, Carbs_g: 0, Fat_g: 0, Protein_g: 3 }))).toBe(true)
    expect(isPushable(entry({ Calories: 120, Protein_g: 0, Carbs_g: 0, Fat_g: 0 }))).toBe(true)
  })

  it('rejects an entry with nothing to record', () => {
    expect(isPushable(entry({ Calories: 0, Protein_g: 0, Carbs_g: 0, Fat_g: 0 }))).toBe(false)
  })
})

describe('entryToSample', () => {
  it('maps macros and stamps the content hash', () => {
    const s = entryToSample(entry())
    expect(s).toMatchObject({ id: '1', calories: 500, protein: 30, carbs: 40, fat: 20 })
    expect(s?.hash).toBe(entryContentHash(entry()))
    expect(s?.date).toBe('2026-06-12T18:30:00.000Z')
  })

  it('omits zero macros so HealthKit gets no empty samples', () => {
    const s = entryToSample(entry({ Fat_g: 0 }))
    expect(s?.fat).toBeUndefined()
  })

  it('returns null for entries that cannot be written', () => {
    expect(entryToSample(entry({ Id: undefined }))).toBeNull()
    expect(entryToSample(entry({ Calories: 0, Protein_g: 0, Carbs_g: 0, Fat_g: 0 }))).toBeNull()
    expect(entryToSample(entry({ DateTime: 'not a date' }))).toBeNull()
  })
})

describe('daySetHash', () => {
  it('is independent of the order entries arrive in', () => {
    const a = entriesToSamples([entry({ Id: 1 }), entry({ Id: 2, Calories: 100 })])
    const b = entriesToSamples([entry({ Id: 2, Calories: 100 }), entry({ Id: 1 })])
    expect(daySetHash(a)).toBe(daySetHash(b))
  })

  it('distinguishes an empty day from a populated one', () => {
    expect(daySetHash([])).toBe('empty')
    expect(daySetHash(entriesToSamples([entry()]))).not.toBe('empty')
  })

  it('changes when a meal is added, edited, or removed', () => {
    const one = entriesToSamples([entry({ Id: 1 })])
    const edited = entriesToSamples([entry({ Id: 1, Calories: 900 })])
    const two = entriesToSamples([entry({ Id: 1 }), entry({ Id: 2 })])
    expect(daySetHash(edited)).not.toBe(daySetHash(one))
    expect(daySetHash(two)).not.toBe(daySetHash(one))
  })
})

describe('daysForEntries', () => {
  it('resolves the local day, not the UTC one', () => {
    // 01:58 UTC on the 13th is still the evening of the 12th in EDT.
    expect(daysForEntries([entry({ DateTime: '2026-06-13 01:58:00+00:00' })], EDT)).toEqual([
      '2026-06-12',
    ])
  })

  it('returns both days when an entry moves across a day boundary', () => {
    // The day it left must be reconciled too, or a ghost meal is left behind.
    const before = entry({ DateTime: '2026-06-13 01:58:00+00:00' }) // Jun 12 EDT
    const after = entry({ DateTime: '2026-06-13 15:00:00+00:00' }) // Jun 13 EDT
    expect(daysForEntries([after, before], EDT)).toEqual(['2026-06-12', '2026-06-13'])
  })

  it('ignores unusable rows', () => {
    expect(daysForEntries([null, undefined, entry({ DateTime: 'nonsense' })], EDT)).toEqual([])
  })
})

describe('daysForToolResult', () => {
  const ok = (over: Partial<ToolResult>): ToolResult => ({ ok: true, ...over }) as ToolResult

  it('covers a logged meal', () => {
    expect(daysForToolResult('save_food_entry', ok({ entry: entry() }), EDT)).toEqual(['2026-06-12'])
  })

  it('covers both sides of an edit that re-times a meal', () => {
    const result = ok({
      entry: entry({ DateTime: '2026-06-14 15:00:00+00:00' }),
      before: entry({ DateTime: '2026-06-12 18:30:00+00:00' }),
    })
    expect(daysForToolResult('update_food_entry', result, EDT)).toEqual(['2026-06-12', '2026-06-14'])
  })

  it('covers a deletion using the before-snapshot', () => {
    // After a delete there is no after-state; the snapshot is the only record
    // of which day just lost a meal.
    expect(daysForToolResult('delete_food_entry', ok({ before: entry() }), EDT)).toEqual([
      '2026-06-12',
    ])
  })

  it('covers batch tools', () => {
    const saved = ok({ entries: [entry({ Id: 1 }), entry({ Id: 2, DateTime: '2026-06-15 12:00:00+00:00' })] })
    expect(daysForToolResult('save_food_entries', saved, EDT)).toEqual(['2026-06-12', '2026-06-15'])

    const deleted = ok({ before_many: [entry({ DateTime: '2026-06-01 12:00:00+00:00' })] })
    expect(daysForToolResult('delete_food_entries', deleted, EDT)).toEqual(['2026-06-01'])
  })

  it('ignores reads and non-food tools', () => {
    expect(daysForToolResult('list_entries', ok({ entries: [entry()] }), EDT)).toEqual([])
    expect(daysForToolResult('web_search', ok({}), EDT)).toEqual([])
  })

  it('ignores failed tool calls', () => {
    const failed = { ok: false, entry: entry() } as ToolResult
    expect(daysForToolResult('save_food_entry', failed, EDT)).toEqual([])
  })
})

describe('recentDays', () => {
  it('returns an inclusive window ending today, oldest first', () => {
    expect(recentDays(3, '2026-06-12')).toEqual(['2026-06-10', '2026-06-11', '2026-06-12'])
  })

  it('handles a single-day window', () => {
    expect(recentDays(1, '2026-06-12')).toEqual(['2026-06-12'])
  })
})

describe('backfillDays', () => {
  const TODAY = '2026-08-16'

  it('covers at least the floor window when history is short', () => {
    // Data starting 70 days ago still gets a full-year sweep, so days whose
    // entries were all deleted still get their HealthKit leftovers cleaned.
    const days = backfillDays('2026-06-07', TODAY)
    expect(days).toHaveLength(BACKFILL_FLOOR_DAYS)
    expect(days[days.length - 1]).toBe(TODAY)
  })

  it('extends past the floor to reach the earliest entry', () => {
    const days = backfillDays('2024-09-01', TODAY)
    expect(days[0]).toBe('2024-09-01')
    expect(days[days.length - 1]).toBe(TODAY)
    expect(days.length).toBeGreaterThan(BACKFILL_FLOOR_DAYS)
  })

  it('caps a corrupt earliest date instead of queueing decades', () => {
    // An epoch-zero parse ('1970-01-01') must not produce 20k reconciles.
    const days = backfillDays('1970-01-01', TODAY)
    expect(days).toHaveLength(BACKFILL_MAX_DAYS)
  })

  it('falls back to the floor window with no entries at all', () => {
    expect(backfillDays(null, TODAY)).toHaveLength(BACKFILL_FLOOR_DAYS)
  })

  it('is contiguous and ascending', () => {
    const days = backfillDays(null, TODAY)
    for (let i = 1; i < days.length; i++) expect(days[i] > days[i - 1]).toBe(true)
  })
})

describe('dayBounds', () => {
  it('spans the full local day as UTC instants', () => {
    const { start, end } = dayBounds('2026-06-12', EDT)
    expect(start.toISOString()).toBe('2026-06-12T04:00:00.000Z')
    expect(end.toISOString()).toBe('2026-06-13T03:59:59.999Z')
  })
})

describe('persisted sync state', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('accumulates dirty days without duplicates and keeps them sorted', () => {
    markDaysDirty(['2026-06-12', '2026-06-10'])
    markDaysDirty(['2026-06-12', '2026-06-11'])
    expect(getDirtyDays()).toEqual(['2026-06-10', '2026-06-11', '2026-06-12'])
  })

  it('clears only the days handed back', () => {
    markDaysDirty(['2026-06-10', '2026-06-11'])
    clearDirtyDays(['2026-06-10'])
    expect(getDirtyDays()).toEqual(['2026-06-11'])
  })

  it('survives corrupt storage', () => {
    localStorage.setItem(DIRTY_DAYS_KEY, '{not json')
    expect(getDirtyDays()).toEqual([])
    localStorage.setItem(DAY_LEDGER_KEY, '[]')
    expect(getDayLedger()).toEqual({})
  })

  it('records and resets the day ledger', () => {
    recordDaySynced('2026-06-12', 'abc123')
    expect(getDayLedger()['2026-06-12']).toBe('abc123')
    resetDayLedger()
    expect(getDayLedger()).toEqual({})
  })

  it('defaults auto-sync on, and round-trips the setting', () => {
    expect(isAutoSyncEnabled()).toBe(true)
    setAutoSyncEnabled(false)
    expect(isAutoSyncEnabled()).toBe(false)
    setAutoSyncEnabled(true)
    expect(isAutoSyncEnabled()).toBe(true)
  })
})
