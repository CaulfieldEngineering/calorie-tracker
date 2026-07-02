import { describe, it, expect } from 'vitest'
import { computeBmr, lbToKg } from './bmr-calculator'
import { health } from './index'

describe('computeBmr (Mifflin-St Jeor)', () => {
  it('computes the male formula: 10·kg + 6.25·cm − 5·age + 5', () => {
    // 10*80 + 6.25*180 − 5*30 + 5 = 800 + 1125 − 150 + 5 = 1780
    expect(computeBmr({ heightCm: 180, ageYears: 30, sex: 'male', weightKg: 80 })).toBe(1780)
  })

  it('computes the female formula: 10·kg + 6.25·cm − 5·age − 161', () => {
    // 800 + 1125 − 150 − 161 = 1614
    expect(computeBmr({ heightCm: 180, ageYears: 30, sex: 'female', weightKg: 80 })).toBe(1614)
  })

  it('rounds to the nearest kcal', () => {
    // 10*72.4 + 6.25*167 − 5*41 + 5 = 724 + 1043.75 − 205 + 5 = 1567.75 → 1568
    expect(computeBmr({ heightCm: 167, ageYears: 41, sex: 'male', weightKg: 72.4 })).toBe(1568)
  })

  it('returns null when any field is missing', () => {
    const base = { heightCm: 180, ageYears: 30, sex: 'male', weightKg: 80 } as const
    expect(computeBmr({ ...base, heightCm: null })).toBeNull()
    expect(computeBmr({ ...base, ageYears: null })).toBeNull()
    expect(computeBmr({ ...base, sex: null })).toBeNull()
    expect(computeBmr({ ...base, weightKg: null })).toBeNull()
  })

  it('returns null for non-finite or non-positive numbers', () => {
    expect(computeBmr({ heightCm: NaN, ageYears: 30, sex: 'male', weightKg: 80 })).toBeNull()
    expect(computeBmr({ heightCm: 180, ageYears: 30, sex: 'male', weightKg: 0 })).toBeNull()
    expect(computeBmr({ heightCm: 180, ageYears: 30, sex: 'male', weightKg: -5 })).toBeNull()
  })
})

describe('lbToKg', () => {
  it('is the inverse of health.kgToLb', () => {
    expect(lbToKg(health.kgToLb(80))).toBeCloseTo(80, 6)
  })

  it('converts a known value', () => {
    expect(lbToKg(220.462)).toBeCloseTo(100, 3)
  })
})
