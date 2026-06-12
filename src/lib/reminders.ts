import { Capacitor } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'
import { loadSettings, type MealReminder } from './settings'

/**
 * Daily meal-logging reminders, delivered as repeating iOS local
 * notifications. Native shell only — the web/PWA has no background
 * scheduler, so everything here no-ops outside Capacitor.
 *
 * Sync strategy: idempotent cancel-all-then-reschedule from settings.
 * Called whenever the reminders list changes in Settings and once on
 * app launch (schedules survive app updates but re-asserting is cheap
 * and heals any drift after a reinstall).
 *
 * Notification ids: stable hash-free block starting at REMINDER_ID_BASE,
 * indexed by position — fine because we always clear the whole block
 * before scheduling.
 */
const REMINDER_ID_BASE = 9000
const MAX_REMINDERS = 6

export function isNativeReminderPlatform(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

/** Request notification permission. Returns true when granted. */
export async function ensureNotificationPermission(): Promise<boolean> {
  if (!isNativeReminderPlatform()) return false
  try {
    const cur = await LocalNotifications.checkPermissions()
    if (cur.display === 'granted') return true
    const asked = await LocalNotifications.requestPermissions()
    return asked.display === 'granted'
  } catch {
    return false
  }
}

/**
 * Cancel the reminder id block and reschedule every enabled reminder as
 * a daily repeat. Safe to call repeatedly.
 */
export async function syncReminders(reminders: MealReminder[]): Promise<void> {
  if (!isNativeReminderPlatform()) return
  try {
    // Clear our whole id block (covers removed/disabled rows).
    const pending = await LocalNotifications.getPending()
    const ours = pending.notifications.filter(
      (n) => n.id >= REMINDER_ID_BASE && n.id < REMINDER_ID_BASE + MAX_REMINDERS,
    )
    if (ours.length > 0) {
      await LocalNotifications.cancel({ notifications: ours.map((n) => ({ id: n.id })) })
    }

    const active = reminders.filter((r) => r.enabled).slice(0, MAX_REMINDERS)
    if (active.length === 0) return

    await LocalNotifications.schedule({
      notifications: active.map((r, i) => {
        const [h, m] = r.time.split(':').map((v) => parseInt(v, 10))
        return {
          id: REMINDER_ID_BASE + i,
          title: 'Calorie Tracker',
          body: r.label || 'Log your meal',
          schedule: {
            on: { hour: Number.isFinite(h) ? h : 12, minute: Number.isFinite(m) ? m : 0 },
            repeats: true,
            allowWhileIdle: true,
          },
        }
      }),
    })
  } catch (err) {
    console.warn('[reminders] sync failed:', err)
  }
}

let initialized = false

/** Re-assert schedules on app launch. Idempotent. */
export function initReminders(): void {
  if (initialized) return
  initialized = true
  if (!isNativeReminderPlatform()) return
  const { reminders } = loadSettings()
  if (reminders.some((r) => r.enabled)) {
    // Don't prompt for permission at launch — only re-sync if the user
    // already enabled reminders (which prompted at enable time).
    void syncReminders(reminders)
  }
}
