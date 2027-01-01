/** Live reads for the screens: shown from the phone at once, then from the server, and again when something changes. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { entriesIn, ENTRIES_CHANGED_EVENT, loadDiary } from './diary'
import { listEntries, listWater, WATER_EVENT, type WaterRow } from './api'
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
  const now = useRef('')
  now.current = `${from} ${to}`
  useEffect(() => {
    const show = () => setList(entriesIn(from, to))
    show()
    void loadDiary().then(show)
    window.addEventListener(ENTRIES_CHANGED_EVENT, show)
    return () => window.removeEventListener(ENTRIES_CHANGED_EVENT, show)
  }, [from, to])
  useFresh(useCallback(() => { listEntries({ from, to }).then((l) => { if (now.current === `${from} ${to}`) setList(l) }).catch(() => {}) }, [from, to]))
  return list
}

export function useWater(day: string): WaterRow[] {
  const [got, setGot] = useState<{ day: string; list: WaterRow[] }>({ day, list: [] })
  const now = useRef(day)
  now.current = day
  const mark = useOutbox().filter((i) => i.kind.startsWith('water')).map((i) => i.key + (i.error ?? '')).join()
  const load = useCallback(() => {
    const put = (list: WaterRow[]) => { if (now.current === day) setGot({ day, list }) }
    void listWater(day, false).then(put).then(() => listWater(day)).then(put).catch(() => {})
  }, [day])
  useFresh(load)
  useEffect(load, [load, mark])
  useEffect(() => { window.addEventListener(WATER_EVENT, load); return () => window.removeEventListener(WATER_EVENT, load) }, [load])
  return got.day === day ? got.list : []
}

let kept = loadSettings()
window.addEventListener(SETTINGS_EVENT, () => { kept = loadSettings() })
const onSettings = (f: () => void) => { window.addEventListener(SETTINGS_EVENT, f); return () => window.removeEventListener(SETTINGS_EVENT, f) }
export const useSettings = () => useSyncExternalStore(onSettings, () => kept)
