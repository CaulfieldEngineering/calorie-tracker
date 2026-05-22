import { describe, it, expect } from 'vitest'
import { reconstructDiaryFromChatHistory } from './diary-reconstruct'
import type { ChatHistoryRow } from './types'

/**
 * Regression coverage for the #106 last-resort diary reconstruction.
 * The bugs this prevents:
 *  - update without matching assistant tool_call producing ghost rows
 *  - delete failing to remove the row
 *  - out-of-range entries leaking through the from/to filter
 */

function row(p: Partial<ChatHistoryRow>): ChatHistoryRow {
  return {
    Id: p.Id ?? 1,
    Role: p.Role ?? 'user',
    Content: p.Content ?? null,
    ToolCalls: p.ToolCalls ?? null,
    ToolCallId: p.ToolCallId ?? null,
    CreatedAt: p.CreatedAt ?? '2026-05-21T12:00:00Z',
  }
}

describe('reconstructDiaryFromChatHistory', () => {
  it('returns empty for an empty history', () => {
    const r = reconstructDiaryFromChatHistory([], '2026-05-21', '2026-05-21')
    expect(r.entries).toEqual([])
    expect(r.newestEventAt).toBeNull()
  })

  it('reconstructs from save_food_entry results', () => {
    const rows: ChatHistoryRow[] = [
      row({
        Id: 1,
        Role: 'assistant',
        ToolCalls: JSON.stringify([
          { id: 'tc1', function: { name: 'save_food_entry', arguments: '{}' } },
        ]),
      }),
      row({
        Id: 2,
        Role: 'tool',
        ToolCallId: 'tc1',
        Content: JSON.stringify({
          ok: true,
          action: 'logged',
          entry: { Id: 100, Title: 'Banana', DateTime: '2026-05-21 09:00:00', Calories: 90 },
        }),
      }),
    ]
    const r = reconstructDiaryFromChatHistory(rows, '2026-05-21', '2026-05-21')
    expect(r.entries).toHaveLength(1)
    expect(r.entries[0].Id).toBe(100)
    expect(r.entries[0].Title).toBe('Banana')
  })

  it('an update replaces the prior row', () => {
    const rows: ChatHistoryRow[] = [
      row({
        Id: 1,
        Role: 'assistant',
        ToolCalls: JSON.stringify([
          { id: 'tc1', function: { name: 'save_food_entry', arguments: '{}' } },
        ]),
      }),
      row({
        Id: 2,
        Role: 'tool',
        ToolCallId: 'tc1',
        Content: JSON.stringify({
          ok: true,
          action: 'logged',
          entry: { Id: 100, Title: 'Banana', DateTime: '2026-05-21 09:00:00', Calories: 90 },
        }),
      }),
      row({
        Id: 3,
        Role: 'assistant',
        ToolCalls: JSON.stringify([
          { id: 'tc2', function: { name: 'update_food_entry', arguments: '{}' } },
        ]),
      }),
      row({
        Id: 4,
        Role: 'tool',
        ToolCallId: 'tc2',
        Content: JSON.stringify({
          ok: true,
          action: 'updated',
          entry: { Id: 100, Title: 'Banana', DateTime: '2026-05-21 09:00:00', Calories: 120 },
        }),
      }),
    ]
    const r = reconstructDiaryFromChatHistory(rows, '2026-05-21', '2026-05-21')
    expect(r.entries).toHaveLength(1)
    expect(r.entries[0].Calories).toBe(120)
  })

  it('a delete removes the row', () => {
    const rows: ChatHistoryRow[] = [
      row({
        Id: 1,
        Role: 'assistant',
        ToolCalls: JSON.stringify([
          { id: 'tc1', function: { name: 'save_food_entry', arguments: '{}' } },
        ]),
      }),
      row({
        Id: 2,
        Role: 'tool',
        ToolCallId: 'tc1',
        Content: JSON.stringify({
          ok: true,
          action: 'logged',
          entry: { Id: 100, Title: 'Banana', DateTime: '2026-05-21 09:00:00', Calories: 90 },
        }),
      }),
      row({
        Id: 3,
        Role: 'assistant',
        ToolCalls: JSON.stringify([
          { id: 'tc2', function: { name: 'delete_food_entry', arguments: '{}' } },
        ]),
      }),
      row({
        Id: 4,
        Role: 'tool',
        ToolCallId: 'tc2',
        Content: JSON.stringify({
          ok: true,
          action: 'deleted',
          before: { Id: 100, Title: 'Banana', DateTime: '2026-05-21 09:00:00', Calories: 90 },
        }),
      }),
    ]
    const r = reconstructDiaryFromChatHistory(rows, '2026-05-21', '2026-05-21')
    expect(r.entries).toEqual([])
  })

  it('filters out entries outside the requested date range', () => {
    const rows: ChatHistoryRow[] = [
      row({
        Id: 1,
        Role: 'assistant',
        ToolCalls: JSON.stringify([
          { id: 'tc1', function: { name: 'save_food_entry', arguments: '{}' } },
        ]),
      }),
      row({
        Id: 2,
        Role: 'tool',
        ToolCallId: 'tc1',
        Content: JSON.stringify({
          ok: true,
          action: 'logged',
          entry: { Id: 100, Title: 'Banana', DateTime: '2026-05-21 09:00:00', Calories: 90 },
        }),
      }),
      row({
        Id: 3,
        Role: 'assistant',
        ToolCalls: JSON.stringify([
          { id: 'tc2', function: { name: 'save_food_entry', arguments: '{}' } },
        ]),
      }),
      row({
        Id: 4,
        Role: 'tool',
        ToolCallId: 'tc2',
        Content: JSON.stringify({
          ok: true,
          action: 'logged',
          entry: { Id: 101, Title: 'Apple', DateTime: '2026-05-19 09:00:00', Calories: 80 },
        }),
      }),
    ]
    const r = reconstructDiaryFromChatHistory(rows, '2026-05-21', '2026-05-21')
    expect(r.entries).toHaveLength(1)
    expect(r.entries[0].Title).toBe('Banana')
  })

  it('skips tool_results with no matching assistant tool_call', () => {
    const rows: ChatHistoryRow[] = [
      row({
        Id: 1,
        Role: 'tool',
        ToolCallId: 'unknown',
        Content: JSON.stringify({
          ok: true,
          action: 'logged',
          entry: { Id: 100, Title: 'Orphan', DateTime: '2026-05-21 09:00:00', Calories: 90 },
        }),
      }),
    ]
    const r = reconstructDiaryFromChatHistory(rows, '2026-05-21', '2026-05-21')
    expect(r.entries).toEqual([])
  })
})
