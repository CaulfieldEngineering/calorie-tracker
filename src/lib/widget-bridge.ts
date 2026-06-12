import { Capacitor, registerPlugin } from '@capacitor/core'
import { ENTRIES_CHANGED_EVENT, readEntryCache } from './diary-cache'
import { loadSettings } from './settings'
import { entryLocalDate, localDate, localOffsetMinutes } from './time'

/**
 * Bridge to the home-screen widget (devnote #144).
 *
 * Native side: ios/App/App/WidgetBridgePlugin.swift — writes the JSON
 * summary into the App Group container and reloads WidgetKit timelines.
 * Only registered inside the native shell; on web/PWA every call here is
 * a no-op.
 *
 * Data flow: diary-cache dispatches `ct:entries-changed` on every cache
 * write (fetch, merge, or chat tool-result seed). We listen, recompute
 * today's totals from the cache, and push. The cache is the one choke
 * point all entry data already flows through, so the widget stays fresh
 * without per-page wiring.
 */
interface WidgetBridgePlugin {
  updateSummary(options: { summary: string }): Promise<void>
}

const WidgetBridge = registerPlugin<WidgetBridgePlugin>('WidgetBridge')

function isNative(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

async function pushTodaySummary(): Promise<void> {
  if (!isNative()) return
  const cache = readEntryCache()
  if (!cache) return
  const today = localDate()
  // Only push when the cache window actually covers today — a week-old
  // cache of a past range would zero the widget incorrectly.
  if (cache.from > today || cache.to < today) return

  const offset = localOffsetMinutes()
  const totals = cache.rows
    .filter((r) => entryLocalDate(r.DateTime, offset) === today)
    .reduce(
      (acc, r) => ({
        calories: acc.calories + (r.Calories ?? 0),
        proteinG: acc.proteinG + (r.Protein_g ?? 0),
        carbsG: acc.carbsG + (r.Carbs_g ?? 0),
        fatG: acc.fatG + (r.Fat_g ?? 0),
      }),
      { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 },
    )

  const settings = loadSettings()
  const summary = JSON.stringify({
    ...totals,
    kcalTarget: settings.dailyKcal,
    proteinTarget: settings.dailyProteinG,
    date: today,
    updatedAt: Date.now(),
  })

  try {
    await WidgetBridge.updateSummary({ summary })
  } catch {
    // Plugin missing (old shell build) — harmless.
  }
}

let initialized = false

/** Idempotent. Called once from App mount. */
export function initWidgetBridge(): void {
  if (initialized || typeof window === 'undefined') return
  initialized = true
  if (!isNative()) return
  window.addEventListener(ENTRIES_CHANGED_EVENT, () => void pushTodaySummary())
  // Initial push so the widget catches up right when the app opens.
  void pushTodaySummary()
}
