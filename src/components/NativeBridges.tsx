import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { App as CapApp } from '@capacitor/app'
import { initWidgetBridge } from '../lib/widget-bridge'
import { initReminders } from '../lib/reminders'
import { initNutritionSync } from '../lib/health/sync-engine'

/** Fired when a widget deep link asks for the camera; AttachButton listens. */
export const OPEN_CAMERA_EVENT = 'ct:open-camera'

/**
 * Native-shell glue, rendered once inside the router (devnote #144).
 *
 * - Starts the widget data bridge (today's totals → App Group container).
 * - Starts the Apple Health nutrition sync (logged meals → HealthKit, kept in
 *   step as entries are added, edited, and deleted).
 * - Handles calorietracker:// deep links from the home-screen widget:
 *     calorietracker://chat   → navigate to Chat
 *     calorietracker://camera → navigate to Chat, then ask the composer
 *                               to open the photo picker (best effort —
 *                               WKWebView may require a user gesture; if
 *                               blocked, the user is at least on Chat with
 *                               the attach button one tap away).
 *
 * Renders nothing; all effects are native-only no-ops on web/PWA.
 */
export function NativeBridges() {
  const navigate = useNavigate()

  useEffect(() => {
    initWidgetBridge()
    initReminders()
    initNutritionSync()

    if (!Capacitor.isNativePlatform()) return

    const sub = CapApp.addListener('appUrlOpen', ({ url }) => {
      if (!url.startsWith('calorietracker://')) return
      navigate('/')
      if (url.includes('camera')) {
        // Give Chat a beat to mount before asking for the picker.
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent(OPEN_CAMERA_EVENT))
        }, 350)
      }
    })

    return () => {
      void sub.then((h) => h.remove())
    }
  }, [navigate])

  return null
}
