import { describe, it, expect, afterEach, vi } from 'vitest'
import type { FoodEntry } from './types'
import { buildDailyCsv, buildEntriesCsv, deliverFiles, toCsv } from './export-data'

/** EDT — the timezone every date-boundary bug in this app has surfaced in. */
const EDT = -240

function entry(over: Partial<FoodEntry> = {}): FoodEntry {
  return {
    Id: 1,
    DateTime: '2026-06-12 16:30:00+00:00',
    Meal: 'lunch',
    Title: 'Chicken bowl',
    Description: 'Grilled chicken, rice',
    Calories: 500,
    Protein_g: 40,
    Carbs_g: 55,
    Fat_g: 12,
    AI_Confidence: 'high',
    ...over,
  } as FoodEntry
}

function lines(csv: string): string[] {
  return csv.replace(/^\ufeff/, '').trimEnd().split('\r\n')
}

describe('toCsv', () => {
  it('starts with a UTF-8 BOM so Excel decodes unicode correctly', () => {
    expect(toCsv(['A'], [['ü']]).startsWith('\ufeff')).toBe(true)
  })

  it('escapes quotes, commas, and newlines', () => {
    const out = lines(toCsv(['A', 'B'], [['say "hi", ok', 'line1\nline2']]))
    // The embedded newline keeps the row on multiple physical lines — assert
    // on the raw string instead.
    expect(out[0]).toBe('A,B')
    expect(toCsv(['A'], [['say "hi", ok']])).toContain('"say ""hi"", ok"')
    expect(toCsv(['A'], [['line1\nline2']])).toContain('"line1\nline2"')
  })

  it('renders null/undefined as empty cells', () => {
    expect(lines(toCsv(['A', 'B'], [[null, undefined]]))[1]).toBe(',')
  })
})

describe('buildDailyCsv', () => {
  it('buckets by LOCAL day, not the stored UTC day', () => {
    // 01:58Z on Jun 13 is the evening of Jun 12 in EDT — the #131b class.
    const csv = buildDailyCsv([entry({ DateTime: '2026-06-13 01:58:00+00:00' })], EDT)
    expect(lines(csv)[1]).toMatch(/^2026-06-12,/)
  })

  it('totals a day and counts its entries', () => {
    const csv = buildDailyCsv(
      [
        entry({ Id: 1, Calories: 500, Protein_g: 40, Carbs_g: 55, Fat_g: 12 }),
        entry({ Id: 2, Calories: 300, Protein_g: 10, Carbs_g: 20, Fat_g: 8 }),
      ],
      EDT,
    )
    expect(lines(csv)).toEqual([
      'Date,Calories,Protein_g,Carbs_g,Fat_g,Entries',
      '2026-06-12,800,50,75,20,2',
    ])
  })

  it('sorts days ascending and skips unparseable dates', () => {
    const csv = buildDailyCsv(
      [
        entry({ Id: 3, DateTime: '2026-06-20 12:00:00+00:00' }),
        entry({ Id: 1, DateTime: '2026-06-01 12:00:00+00:00' }),
        entry({ Id: 9, DateTime: 'garbage' }),
      ],
      EDT,
    )
    const days = lines(csv).slice(1).map((l) => l.split(',')[0])
    expect(days).toEqual(['2026-06-01', '2026-06-20'])
  })

  it('treats null macros as zero instead of NaN-poisoning the totals', () => {
    const csv = buildDailyCsv([entry({ Fat_g: null as unknown as number })], EDT)
    expect(lines(csv)[1]).toBe('2026-06-12,500,40,55,0,1')
  })
})

describe('buildEntriesCsv', () => {
  it('emits local date and time with the full field set', () => {
    const rows = lines(buildEntriesCsv([entry()], EDT))
    expect(rows[0]).toBe(
      'Date,Time,Meal,Title,Description,Calories,Protein_g,Carbs_g,Fat_g,AI_Confidence,Id',
    )
    expect(rows[1]).toBe('2026-06-12,12:30,lunch,Chicken bowl,"Grilled chicken, rice",500,40,55,12,high,1')
  })

  it('orders chronologically regardless of input order', () => {
    const rows = lines(
      buildEntriesCsv(
        [
          entry({ Id: 2, DateTime: '2026-06-12 22:00:00+00:00' }),
          entry({ Id: 1, DateTime: '2026-06-12 12:00:00+00:00' }),
        ],
        EDT,
      ),
    )
    expect(rows[1].endsWith(',1')).toBe(true)
    expect(rows[2].endsWith(',2')).toBe(true)
  })
})

describe('deliverFiles', () => {
  const nav = navigator as unknown as Record<string, unknown>
  const original = { share: nav.share, canShare: nav.canShare }

  afterEach(() => {
    nav.share = original.share
    nav.canShare = original.canShare
    vi.restoreAllMocks()
  })

  it('prefers one share sheet carrying every file', async () => {
    const share = vi.fn(async () => undefined)
    nav.share = share
    nav.canShare = () => true
    const result = await deliverFiles([
      { name: 'a.csv', content: 'a' },
      { name: 'b.csv', content: 'b' },
    ])
    expect(result).toBe('shared')
    expect(share).toHaveBeenCalledTimes(1)
    const files = (share.mock.calls[0] as unknown as [{ files: File[] }])[0].files
    expect(files.map((f) => f.name)).toEqual(['a.csv', 'b.csv'])
  })

  it('treats the user dismissing the sheet as delivered, not a failure', async () => {
    nav.share = async () => {
      const e = new Error('cancelled')
      e.name = 'AbortError'
      throw e
    }
    nav.canShare = () => true
    expect(await deliverFiles([{ name: 'a.csv', content: 'a' }])).toBe('shared')
  })

  it('falls back to downloads when Web Share is missing', async () => {
    nav.share = undefined
    nav.canShare = undefined
    const clicks: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(this.download)
    })
    const result = await deliverFiles([
      { name: 'a.csv', content: 'a' },
      { name: 'b.csv', content: 'b' },
    ])
    expect(result).toBe('downloaded')
    expect(clicks).toEqual(['a.csv', 'b.csv'])
  })

  it('falls back to downloads on a real share failure', async () => {
    nav.share = async () => {
      throw new Error('share broke')
    }
    nav.canShare = () => true
    const clicks: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(this.download)
    })
    expect(await deliverFiles([{ name: 'a.csv', content: 'a' }])).toBe('downloaded')
    expect(clicks).toEqual(['a.csv'])
  })
})
