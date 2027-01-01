import { describe, expect, it } from 'vitest'
import { readQuick, settle } from './quick'

const log = (t: string) => { const q = readQuick(t); return q?.kind === 'log' ? q.items.map((i) => [i.title, i.kcal, i.p, i.c, i.f]) : q }

describe('words that need no model', () => {
  it('reads one food and its calories', () => {
    expect(log('Chicken burrito 650 calories')).toEqual([['Chicken burrito', 650, 0, 0, 0]])
    expect(log('I had a can of coke, 140 cal')).toEqual([['A can of coke', 140, 0, 0, 0]])
    expect(log('log 2 eggs (140 kcal)')).toEqual([['2 eggs', 140, 0, 0, 0]])
    expect(log('1,200 calories pizza')).toEqual([['Pizza', 1200, 0, 0, 0]])
    expect(log('half an avocado about 120 calories')).toEqual([['Half an avocado', 120, 0, 0, 0]])
  })
  it('reads macros in any order', () => {
    expect(log('protein shake 160 cal, 30g protein, 5 g carbs, 3g fat')).toEqual([['Protein shake', 160, 30, 5, 3]])
    expect(log('yogurt 120 cal P15 C8 F2')).toEqual([['Yogurt', 120, 15, 8, 2]])
  })
  it('splits several foods only when each has its number', () => {
    expect(log('eggs 140 cal, 12g protein and toast 90 cal')).toEqual([['Eggs', 140, 12, 0, 0], ['Toast', 90, 0, 0, 0]])
    expect(log('eggs 140 cal\ncoffee 5 cal')).toEqual([['Eggs', 140, 0, 0, 0], ['Coffee', 5, 0, 0, 0]])
    expect(log('mac and cheese 400 cal')).toEqual([['Mac and cheese', 400, 0, 0, 0]])
    expect(readQuick('eggs 140 cal, toast')).toBeNull()
  })
  it('takes the meal, time and day out of the name', () => {
    const q = readQuick('Lunch yesterday: turkey sandwich 480 cal')
    expect(q).toMatchObject({ kind: 'log', items: [{ title: 'Turkey sandwich', kcal: 480 }], when: { meal: 'Lunch', dayShift: -1 } })
    expect(readQuick('oatmeal 300 calories at 7:30 am')).toMatchObject({ items: [{ title: 'Oatmeal' }], when: { time: '07:30' } })
  })
  it('leaves anything unsure to the model', () => {
    for (const t of ['change the burrito to 500 calories', 'how many calories in a banana?', 'chips 200-300 calories', 'burned 300 calories', 'can you log 200 calories of nuts', 'that was 300 calories not 400',
      'my target is 1700 calories', 'breakfast 300 cal eggs, lunch 500 cal soup', '300 calories', 'same as yesterday']) expect(readQuick(t), t).toBeNull()
  })
  it('knows a name alone, with a count', () => {
    expect(readQuick('huel')).toMatchObject({ kind: 'known', name: 'huel', qty: 1 })
    expect(readQuick('2x protein bar for breakfast')).toMatchObject({ kind: 'known', name: 'protein bar', qty: 2, when: { meal: 'Breakfast' } })
  })
  it('knows total and undo', () => {
    for (const t of ['total', "what's my total today?", 'how many calories so far', 'How many calories have I had today?']) expect(readQuick(t), t).toEqual({ kind: 'total' })
    for (const t of ['undo', 'Undo that', 'delete the last one.']) expect(readQuick(t), t).toEqual({ kind: 'undo' })
  })
})

describe('when it was eaten', () => {
  const w = { meal: null, time: null, dayShift: 0 } as const
  it('is now, and the meal follows the clock', () => expect(settle(w, '12:10')).toEqual({ time: '12:10', meal: 'Lunch' }))
  it('is the usual time for an earlier meal', () => expect(settle({ ...w, meal: 'Breakfast' }, '20:00')).toEqual({ time: '08:00', meal: 'Breakfast' }))
  it('is never later than now', () => expect(settle({ ...w, meal: 'Dinner' }, '16:20')).toEqual({ time: '16:20', meal: 'Dinner' }))
})
