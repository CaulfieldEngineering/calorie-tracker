import { describe, it, expect, beforeEach } from 'vitest'
import { loadSettings, saveSettings } from './settings'

const KEY = 'calorie-tracker.settings.v1'

describe('loadSettings profile migration', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('returns null profile fields when nothing is stored', () => {
    const s = loadSettings()
    expect(s.birthDate).toBeNull()
    expect(s.heightCm).toBeNull()
    expect(s.sex).toBeNull()
    expect(s.weightLb).toBeNull()
  })

  it('migrates a legacy stored ageYears to an approximate Jan-1 birth date', () => {
    localStorage.setItem(KEY, JSON.stringify({ ageYears: 41, heightCm: 180 }))
    const s = loadSettings()
    expect(s.birthDate).toBe(`${new Date().getFullYear() - 41}-01-01`)
    expect(s.heightCm).toBe(180)
    expect('ageYears' in s).toBe(false)
  })

  it('does not overwrite an existing birthDate with the legacy age', () => {
    localStorage.setItem(KEY, JSON.stringify({ ageYears: 41, birthDate: '1985-03-15' }))
    expect(loadSettings().birthDate).toBe('1985-03-15')
  })

  it('round-trips birthDate through save/load', () => {
    const s = loadSettings()
    saveSettings({ ...s, birthDate: '1985-03-15', weightLb: 184.2 })
    const reloaded = loadSettings()
    expect(reloaded.birthDate).toBe('1985-03-15')
    expect(reloaded.weightLb).toBe(184.2)
  })
})
