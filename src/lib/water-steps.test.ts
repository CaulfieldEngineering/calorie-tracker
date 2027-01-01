import { describe, expect, it } from 'vitest'
import { waterWords } from './water-steps'

describe('water in words', () => {
  it.each([
    [12, '10:30', '20 oz to go by noon'], [0, '00:10', '32 oz to go by noon'], [40, '10:30', '24 oz to go by 5 PM'],
    [20, '12:00', '12 oz behind, 44 oz to go by 5 PM'], [64, '17:00', '36 oz to go by 10 PM'], [31.6, '11:59', '32 oz to go by 5 PM'],
    [50, '18:00', '14 oz behind, 50 oz to go by 10 PM'], [70, '22:30', '30 oz short of 100'], [100, '09:00', '100 oz reached'], [120, '23:00', '100 oz reached'],
  ])('%s oz at %s', (oz, at, words) => expect(waterWords(oz, at)).toBe(words))
})
