/** Live reads for the screens: shown from the phone at once, then from the server, and again when something changes. */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { entriesIn, ENTRIES_CHANGED_EVENT, loadDiary } from './diary'
import { listEntries } from './api'
import { isUp, onConnection } from './net'
import { onOutbox, outbox } from './outbox'
import { loadSettings, SETTINGS_EVENT } from './settings'
import type { FoodEntry } from './types'

export const useOutbox = () => useSyncExternalStore(onOutbox, outbox)
export const useUp = () => useSyncExternalStore(onConnection, isUp)

/** Runs at once, when the app comes back, and every minute while it is open. */
export function useFresh(fn: () => void) {
  useEffect(() => {
    fn()
    const go = () => { if (document.visibilityState === 'visible') fn() }
    document.addEventListener('visibilitychange', go)
    const t = setInterval(go, 60_000)
    return () => { document.removeEventListener('visibilitychange', go); clearInterval(t) }
  }, [fn])
}

export function useEntries(from: string, to: string): FoodEntry[] {
  const [list, setList] = useState<FoodEntry[]>(() => entriesIn(from, to))
  useEffect(() => {
    const show = () => setList(entriesIn(from, to))
    show()
    void loadDiary().then(show)
    window.addEventListener(ENTRIES_CHANGED_EVENT, show)
    return () => window.removeEventListener(ENTRIES_CHANGED_EVENT, show)
  }, [from, to])
  useFresh(useCallback(() => { listEntries({ from, to }).then(setList).catch(() => {}) }, [from, to]))
  return list
}

let kept = loadSettings()
window.addEventListener(SETTINGS_EVENT, () => { kept = loadSettings() })
const onSettings = (f: () => void) => { window.addEventListener(SETTINGS_EVENT, f); return () => window.removeEventListener(SETTINGS_EVENT, f) }
export const useSettings = () => useSyncExternalStore(onSettings, () => kept)
