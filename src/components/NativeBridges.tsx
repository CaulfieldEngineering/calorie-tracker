/** What ties the page to the iPhone: the widget, reminders, Apple Health, and the widget's links into the app. */
import { useEffect } from 'react'
import { App as CapApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { initNutritionSync } from '../lib/health/sync-engine'
import { startWaterSync } from '../lib/health/water-sync'
import { initReminders } from '../lib/reminders'
import { initWidgetBridge } from '../lib/widget-bridge'
import { go } from '../ui'

export const OPEN_CAMERA_EVENT = 'ct:open-camera'

export function NativeBridges() {
  useEffect(() => {
    initWidgetBridge()
    initReminders()
    initNutritionSync()
    startWaterSync()
    if (!Capacitor.isNativePlatform()) return
    const open = (url?: string) => {
      if (!url?.startsWith('calorietracker://')) return
      go('chat')
      if (url.includes('camera')) setTimeout(() => window.dispatchEvent(new Event(OPEN_CAMERA_EVENT)), 350)
    }
    void CapApp.getLaunchUrl().then((r) => open(r?.url))
    const sub = CapApp.addListener('appUrlOpen', ({ url }) => open(url))
    return () => { void sub.then((h) => h.remove()) }
  }, [])
  return null
}
