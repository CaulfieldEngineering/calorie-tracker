/** Hands today's totals to the home-screen widget whenever the diary changes. A target goes along only when one is set. */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { entriesIn, ENTRIES_CHANGED_EVENT, loadDiary, totals } from './diary'
import { loadSettings, SETTINGS_EVENT } from './settings'
import { localDate } from './time'

const WidgetBridge = registerPlugin<{ updateSummary(options: { summary: string }): Promise<void>; setDark(options: { dark: boolean }): Promise<void> }>('WidgetBridge')

async function push() {
  void WidgetBridge.setDark({ dark: loadSettings().dark }).catch(() => {})
  await loadDiary()
  const today = localDate(), t = totals(entriesIn(today, today)), s = loadSettings()
  const summary = { calories: t.kcal, proteinG: t.p, carbsG: t.c, fatG: t.f, ...(s.dailyKcal ? { kcalTarget: s.dailyKcal } : {}), ...(s.dailyProteinG ? { proteinTarget: s.dailyProteinG } : {}), dark: s.dark, date: today }
  await WidgetBridge.updateSummary({ summary: JSON.stringify(summary) }).catch(() => {})
}
let on = false
export function initWidgetBridge() {
  if (on || !Capacitor.isNativePlatform()) return
  on = true
  for (const e of [ENTRIES_CHANGED_EVENT, SETTINGS_EVENT]) window.addEventListener(e, () => void push())
  void push()
}
