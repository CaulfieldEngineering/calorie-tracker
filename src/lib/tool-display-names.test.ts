import { describe, it, expect } from 'vitest'
import { getToolDisplayName } from './tool-display-names'
import { findInflightTool } from './inflight-tool'
import type { ChatHistoryRow } from './types'

/**
 * Regression coverage for the live tool-status indicator (#96).
 *
 * Guards against:
 *  - Display-name mapping returning empty / blank for known tools
 *  - Numeric/plural fallbacks regressing (1 entry vs 3 entries)
 *  - findInflightTool returning a tool whose result row already exists
 *  - findInflightTool missing a freshly-issued tool whose result hasn't
 *    landed yet
 *  - JSON-string args vs already-parsed args both handled
 */

describe('getToolDisplayName', () => {
  it('save_food_entry uses the title', () => {
    expect(getToolDisplayName('save_food_entry', { title: 'Chicken Burrito' }))
      .toBe('Logging Chicken Burrito')
  })

  it('save_food_entries pluralises the count', () => {
    expect(
      getToolDisplayName('save_food_entries', {
        entries: [{ title: 'A' }, { title: 'B' }, { title: 'C' }],
      }),
    ).toBe('Logging 3 entries')
  })

  it('save_food_entries with one entry uses that entry title', () => {
    expect(
      getToolDisplayName('save_food_entries', { entries: [{ title: 'Burrito' }] }),
    ).toBe('Logging Burrito')
  })

  it('update_food_entry shows the entry id', () => {
    expect(getToolDisplayName('update_food_entry', { entry_id: 34 })).toBe('Updating entry #34')
  })

  it('update_food_entries pluralises', () => {
    expect(
      getToolDisplayName('update_food_entries', { entries: [{ entry_id: 1 }, { entry_id: 2 }] }),
    ).toBe('Updating 2 entries')
  })

  it('delete_food_entries pluralises', () => {
    expect(getToolDisplayName('delete_food_entries', { entry_ids: [1, 2, 3] }))
      .toBe('Deleting 3 entries')
  })

  it('list_entries with today range reads "today\'s diary"', () => {
    // Build from/to as today's local date.
    const d = new Date()
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    expect(getToolDisplayName('list_entries', { from: iso, to: iso }))
      .toBe("Reading today's diary")
  })

  it('list_saved_meals with a query quotes the query', () => {
    expect(getToolDisplayName('list_saved_meals', { query: 'salad' }))
      .toBe('Searching saved meals: "salad"')
  })

  it('log_saved_meal includes a modifier when present', () => {
    expect(getToolDisplayName('log_saved_meal', { meal_id: 7, modifier: 'with extra dressing' }))
      .toBe('Logging saved meal #7 (with extra dressing)')
  })

  it('parses JSON-string args', () => {
    expect(getToolDisplayName('save_food_entry', '{"title":"Eggs"}'))
      .toBe('Logging Eggs')
  })

  it('unknown tools fall back to a humanised name', () => {
    expect(getToolDisplayName('some_brand_new_tool', {})).toBe('Some brand new tool')
  })
})

describe('findInflightTool', () => {
  function row(overrides: Partial<ChatHistoryRow>): ChatHistoryRow {
    return {
      Id: overrides.Id ?? 1,
      Role: overrides.Role ?? 'user',
      Content: overrides.Content ?? null,
      ToolCalls: overrides.ToolCalls ?? null,
      ToolCallId: overrides.ToolCallId ?? null,
    }
  }

  it('returns null for an empty history', () => {
    expect(findInflightTool([])).toBeNull()
  })

  it('finds an open tool when no result row exists yet', () => {
    const rows: ChatHistoryRow[] = [
      row({ Id: 1, Role: 'user', Content: 'log eggs' }),
      row({
        Id: 2,
        Role: 'assistant',
        ToolCalls: JSON.stringify([
          { id: 'tc1', function: { name: 'save_food_entry', arguments: '{"title":"Eggs"}' } },
        ]),
      }),
    ]
    const tool = findInflightTool(rows)
    expect(tool?.name).toBe('save_food_entry')
    expect((tool?.args as { title?: string })?.title).toBe('Eggs')
  })

  it('returns null when every tool call has a result', () => {
    const rows: ChatHistoryRow[] = [
      row({
        Id: 1,
        Role: 'assistant',
        ToolCalls: JSON.stringify([
          { id: 'tc1', function: { name: 'save_food_entry', arguments: '{}' } },
        ]),
      }),
      row({ Id: 2, Role: 'tool', ToolCallId: 'tc1', Content: '{}' }),
    ]
    expect(findInflightTool(rows)).toBeNull()
  })

  it('walks back past tool rows to the latest assistant-with-calls', () => {
    const rows: ChatHistoryRow[] = [
      row({
        Id: 1,
        Role: 'assistant',
        ToolCalls: JSON.stringify([{ id: 'tc1', function: { name: 'list_entries', arguments: '{}' } }]),
      }),
      row({ Id: 2, Role: 'tool', ToolCallId: 'tc1', Content: '[]' }),
      row({
        Id: 3,
        Role: 'assistant',
        ToolCalls: JSON.stringify([
          { id: 'tc2', function: { name: 'delete_food_entry', arguments: '{"entry_id":5}' } },
        ]),
      }),
    ]
    expect(findInflightTool(rows)?.name).toBe('delete_food_entry')
  })

  it('ignores a stale assistant row that has no tool_calls at the tail', () => {
    const rows: ChatHistoryRow[] = [
      row({
        Id: 1,
        Role: 'assistant',
        ToolCalls: JSON.stringify([{ id: 'tc1', function: { name: 'save_food_entry', arguments: '{}' } }]),
      }),
      row({ Id: 2, Role: 'tool', ToolCallId: 'tc1', Content: '{}' }),
      row({ Id: 3, Role: 'assistant', Content: 'Done.' }),
    ]
    expect(findInflightTool(rows)).toBeNull()
  })
})
