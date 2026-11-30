import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { BellRing, ChevronRight, Lock, LogOut, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { loadSettings, saveSettings, type MealReminder, type UserSettings } from '../lib/settings'
import { isHealthConnected, isHealthNativePlatform } from '../lib/health/connection'
import {
  ensureNotificationPermission,
  isNativeReminderPlatform,
  syncReminders,
} from '../lib/reminders'
import { listDevNotes } from '../lib/api'
import { PageHeader } from '../components/PageHeader'
import { HealthPanel } from '../components/HealthPanel'
import { WeightCard } from '../components/WeightCard'
import { DevNotesModal } from '../components/DevNotesModal'
import { ExportDataButton } from '../components/ExportDataButton'
import { WhatsNewModal } from '../components/WhatsNewModal'
import { Dropdown, type DropdownOption } from '../components/Dropdown'
import { useAuth } from '../contexts/AuthContext'

const REASONING_PRESETS = [
  'anthropic/claude-sonnet-4.6',
  'anthropic/claude-haiku-4.5',
  'openai/gpt-4o',
  'google/gemini-2.5-pro',
]

const VISION_PRESETS = [
  'google/gemini-2.5-flash',
  'google/gemini-2.5-pro',
  'anthropic/claude-sonnet-4.6',
  'openai/gpt-4o',
]

export function SettingsPage() {
  const [settings, setSettings] = useState<UserSettings>(() => loadSettings())
  const [devNotesOpen, setDevNotesOpen] = useState(false)
  const [whatsNewOpen, setWhatsNewOpen] = useState(false)
  const [openNoteCount, setOpenNoteCount] = useState<number | null>(null)
  const { user, configured, signOut } = useAuth()
  const navigate = useNavigate()
  const [signingOut, setSigningOut] = useState(false)

  // Apple Health owns weight when connected (useEnergyData refreshes weightLb
  // from the latest reading), so the field locks. Only when a synced value
  // exists — locking an empty field would leave BMR uncomputable with no way
  // to type a weight. Computed per render; connecting via the panel below
  // shows up on the next visit to this page.
  const weightLocked =
    isHealthNativePlatform() && isHealthConnected() && settings.weightLb != null

  async function handleSignOut() {
    if (signingOut) return
    setSigningOut(true)
    try {
      await signOut()
    } finally {
      setSigningOut(false)
      // Navigate even on failure — supabase-js still wipes local
      // session state on a network-failed signOut, and AuthGate
      // will bounce back to /login on the next render anyway.
      navigate('/login', { replace: true })
    }
  }

  useEffect(() => {
    saveSettings(settings)
  }, [settings])

  // Re-assert the iOS notification schedule whenever the reminders list
  // changes. No-op on web/PWA.
  useEffect(() => {
    void syncReminders(settings.reminders)
  }, [settings.reminders])

  // Pre-fetch the open-notes count for the button badge (devnote #53).
  // Refetched after the modal closes so the badge stays accurate after
  // the user closes / reopens / fixes notes inside the modal.
  useEffect(() => {
    let cancelled = false
    listDevNotes({ status: 'open' })
      .then((rows) => {
        if (!cancelled) setOpenNoteCount(rows.length)
      })
      .catch(() => {
        // Soft fail — no badge shown if the count call fails.
      })
    return () => {
      cancelled = true
    }
  }, [devNotesOpen])

  function update<K extends keyof UserSettings>(key: K, value: UserSettings[K]) {
    setSettings((s) => ({ ...s, [key]: value }))
  }

  // --- Reminders (devnote: meal-logging reminders) -------------------
  const [permissionHint, setPermissionHint] = useState<string | null>(null)
  const MAX_REMINDERS = 6

  function patchReminder(id: string, patch: Partial<MealReminder>) {
    update(
      'reminders',
      settings.reminders.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    )
  }

  function addReminder() {
    if (settings.reminders.length >= MAX_REMINDERS) return
    update('reminders', [
      ...settings.reminders,
      {
        id: Math.random().toString(36).slice(2, 10),
        time: '12:30',
        label: 'Log your meal',
        enabled: false,
      },
    ])
  }

  function removeReminder(id: string) {
    update(
      'reminders',
      settings.reminders.filter((r) => r.id !== id),
    )
  }

  async function toggleReminder(r: MealReminder) {
    if (!r.enabled) {
      // Turning ON — make sure iOS notification permission is granted.
      const ok = await ensureNotificationPermission()
      if (!ok) {
        setPermissionHint(
          isNativeReminderPlatform()
            ? 'Notifications are blocked. Allow them in iOS Settings > Calorie Tracker > Notifications.'
            : 'Reminders fire as iOS notifications — they only work in the iOS app, not the browser.',
        )
        return
      }
      setPermissionHint(null)
    }
    patchReminder(r.id, { enabled: !r.enabled })
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Settings" />

      <div className="flex-1 overflow-y-auto px-4 py-6 md:px-6">
        <div className="mx-auto max-w-3xl space-y-4">
          {/* Profile — the BMR inputs (Calories Out). Birth date instead of a
              stored age so it never goes stale; weight is locked to Apple
              Health when connected (AH is the weight source of truth). */}
          <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5">
            <h2 className="text-sm font-semibold tracking-tight text-slate-100">Profile</h2>
            <p className="mt-1 text-xs text-slate-500">
              Used to calculate your basal metabolic rate (calories burned at rest). Without a
              wearable, this is your Calories Out on the Energy Balance card.
            </p>
            <div className="mt-4 space-y-3 text-sm">
              {/* Birth date + Sex — full width each on phones and 2-col on sm+.
                  The iOS native date control paints wider than its CSS box and
                  overran the Sex column in the cramped side-by-side layout;
                  full width (+ appearance-none) removes any column to overrun. */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="grid min-w-0 gap-1.5">
                <span className="text-[11px] uppercase tracking-wide text-slate-500">Birth date</span>
                <input
                  type="date"
                  value={settings.birthDate ?? ''}
                  onChange={(e) => update('birthDate', e.target.value === '' ? null : e.target.value)}
                  className="w-full min-w-0 appearance-none rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-sm tabular-nums text-slate-100 [color-scheme:dark] focus:border-slate-600 focus:outline-none"
                />
              </label>
              <div className="grid min-w-0 gap-1.5">
                <span className="text-[11px] uppercase tracking-wide text-slate-500">Sex</span>
                <div className="grid grid-cols-2 gap-1" role="tablist" aria-label="Sex">
                  {(['male', 'female'] as const).map((sx) => (
                    <button
                      key={sx}
                      type="button"
                      role="tab"
                      aria-selected={settings.sex === sx}
                      onClick={() => update('sex', sx)}
                      className={`rounded-md px-2 py-2 text-xs capitalize transition-colors ${
                        settings.sex === sx
                          ? 'bg-slate-800 text-slate-100'
                          : 'bg-slate-950 text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      {sx}
                    </button>
                  ))}
                </div>
              </div>
              </div>
              {/* Height + Weight — unchanged 2-col row. */}
              <div className="grid grid-cols-2 gap-3">
              <NullableNumberField
                label="Height (cm)"
                value={settings.heightCm}
                onChange={(v) => update('heightCm', v)}
              />
              {weightLocked ? (
                <div className="grid min-w-0 gap-1.5">
                  <span className="text-[11px] uppercase tracking-wide text-slate-500">Weight (lb)</span>
                  <div className="flex w-full min-w-0 items-center justify-between rounded-md border border-slate-800 bg-slate-950/50 px-3 py-2">
                    <span className="text-sm tabular-nums text-slate-300">{settings.weightLb}</span>
                    <Lock size={12} strokeWidth={1.75} className="shrink-0 text-slate-600" />
                  </div>
                  <span className="text-[11px] text-slate-600">Synced from Apple Health</span>
                </div>
              ) : (
                <NullableNumberField
                  label="Weight (lb)"
                  value={settings.weightLb}
                  onChange={(v) => update('weightLb', v)}
                />
              )}
              </div>
            </div>
          </section>

          {/* Goals — daily targets + the energy goal (formerly two cards). */}
          <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5">
            <h2 className="text-sm font-semibold tracking-tight text-slate-100">Goals</h2>
            <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <NumberField
                label="Daily calories"
                value={settings.dailyKcal}
                onChange={(v) => update('dailyKcal', v)}
              />
              <NumberField
                label="Daily protein (g)"
                value={settings.dailyProteinG}
                onChange={(v) => update('dailyProteinG', v)}
              />
            </div>
            <p className="mt-4 text-[11px] uppercase tracking-wide text-slate-500">Energy goal</p>
            <p className="mt-1 text-xs text-slate-500">
              Colours the Deficit on the Energy Balance card.
            </p>
            <div className="mt-2 grid grid-cols-4 gap-1" role="tablist" aria-label="Energy goal type">
              {(['maintenance', 'deficit', 'surplus', 'custom'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={settings.energyGoalType === t}
                  onClick={() => update('energyGoalType', t)}
                  className={`rounded-md px-2 py-1.5 text-[11px] capitalize transition-colors ${
                    settings.energyGoalType === t
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-500 hover:text-slate-300'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
            <div className="mt-3">
              {settings.energyGoalType === 'maintenance' && (
                <p className="text-xs text-slate-500">Aiming for net 0 — eat roughly what you burn.</p>
              )}
              {(settings.energyGoalType === 'deficit' || settings.energyGoalType === 'surplus') && (
                <div className="flex items-center gap-2">
                  {(settings.energyGoalType === 'deficit' ? [250, 500, 750] : [250, 500]).map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => update('energyGoalKcal', v)}
                      className={`rounded-md border px-3 py-1.5 text-xs tabular-nums transition-colors ${
                        Math.abs(settings.energyGoalKcal) === v
                          ? 'border-slate-600 bg-slate-800 text-slate-100'
                          : 'border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700'
                      }`}
                    >
                      {settings.energyGoalType === 'deficit' ? '−' : '+'}
                      {v}
                    </button>
                  ))}
                  <span className="text-[11px] text-slate-600">kcal/day</span>
                </div>
              )}
              {settings.energyGoalType === 'custom' && (
                <label className="grid max-w-[12rem] gap-1.5">
                  <span className="text-[11px] uppercase tracking-wide text-slate-500">
                    Net target (kcal)
                  </span>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={settings.energyGoalKcal}
                    onChange={(e) => update('energyGoalKcal', Number(e.target.value))}
                    className="w-full min-w-0 rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-sm tabular-nums text-slate-100 focus:border-slate-600 focus:outline-none"
                  />
                  <span className="text-[11px] text-slate-600">
                    Negative = deficit, positive = surplus.
                  </span>
                </label>
              )}
            </div>
          </section>

          <WeightCard />

          <HealthPanel />

          <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold tracking-tight text-slate-100">Reminders</h2>
              <button
                type="button"
                onClick={addReminder}
                disabled={settings.reminders.length >= MAX_REMINDERS}
                className="relative flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-300 transition-colors before:absolute before:-inset-1.5 before:content-[''] hover:border-slate-700 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Plus size={13} strokeWidth={1.75} />
                Add
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Daily notifications to log meals. iOS app only.
            </p>

            {permissionHint && (
              <div className="mt-3 rounded-md border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
                {permissionHint}
              </div>
            )}

            {settings.reminders.length === 0 ? (
              <div className="mt-3 rounded-md border border-dashed border-slate-800 px-3 py-5 text-center text-xs text-slate-500">
                No reminders. Add one to get a daily nudge.
              </div>
            ) : (
              <ul className="mt-3 space-y-2">
                {settings.reminders.map((r) => (
                  <li
                    key={r.id}
                    className="flex items-center gap-2 rounded-md border border-slate-800/60 bg-slate-950/60 p-2.5"
                  >
                    <button
                      type="button"
                      onClick={() => void toggleReminder(r)}
                      role="switch"
                      aria-checked={r.enabled}
                      aria-label={r.enabled ? 'Disable reminder' : 'Enable reminder'}
                      className={`relative h-6 w-10 shrink-0 rounded-full transition-colors before:absolute before:-inset-2.5 before:content-[''] ${
                        r.enabled ? 'bg-emerald-600' : 'bg-slate-700'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
                          r.enabled ? 'left-[18px]' : 'left-0.5'
                        }`}
                      />
                    </button>
                    <input
                      type="time"
                      value={r.time}
                      onChange={(e) => patchReminder(r.id, { time: e.target.value })}
                      className="shrink-0 rounded-md border border-slate-800 bg-slate-950 px-2 py-1.5 font-mono text-xs tabular-nums text-slate-100 [color-scheme:dark]"
                    />
                    <input
                      value={r.label}
                      onChange={(e) => patchReminder(r.id, { label: e.target.value })}
                      placeholder="Log your meal"
                      className="min-w-0 flex-1 rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => removeReminder(r.id)}
                      aria-label="Delete reminder"
                      className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-600 before:absolute before:-inset-2 before:content-[''] hover:bg-rose-950/30 hover:text-rose-400"
                    >
                      <Trash2 size={13} strokeWidth={1.75} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {!isNativeReminderPlatform() && settings.reminders.length > 0 && (
              <p className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-600">
                <BellRing size={11} strokeWidth={1.75} />
                Configured here, delivered by the iOS app.
              </p>
            )}
          </section>

          <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5">
            <h2 className="text-sm font-semibold tracking-tight text-slate-100">AI</h2>
            <p className="mt-1 text-xs text-slate-500">
              Pick a model from the list, or leave on Server default. Custom OpenRouter
              models (anything not in the list) can be set via developer tooling. Browse
              available models at{' '}
              <a
                href="https://openrouter.ai/models"
                target="_blank"
                rel="noreferrer"
                className="text-slate-300 underline decoration-slate-700 hover:decoration-slate-500"
              >
                openrouter.ai/models
              </a>
              .
            </p>

            <div className="mt-4 grid gap-4 text-sm">
              <ModelField
                label="Reasoning Model"
                value={settings.reasoningModel}
                presets={REASONING_PRESETS}
                onChange={(v) => update('reasoningModel', v)}
              />
              <ModelField
                label="Vision Model"
                value={settings.visionModel}
                presets={VISION_PRESETS}
                onChange={(v) => update('visionModel', v)}
              />
            </div>
          </section>

          {/* App — housekeeping rows that used to be four separate cards:
              the camera toggle, What's new (#144, the user-facing changelog),
              Dev Notes (#53, developer-facing, behind a modal), and the OTA
              install page for the sideloaded iOS shell (plain same-origin
              navigation so it works in browser, PWA, and the native WebView). */}
          <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5">
            <h2 className="text-sm font-semibold tracking-tight text-slate-100">App</h2>
            <div className="mt-2 divide-y divide-slate-800/40">
              <div className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-sm text-slate-200">Save photos to Photos</p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Photos taken in the app land in a "Calorie Tracker" album. iOS app only.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => update('savePhotosToAlbum', !settings.savePhotosToAlbum)}
                  role="switch"
                  aria-checked={settings.savePhotosToAlbum}
                  aria-label="Save photos to Photos album"
                  className={`relative h-6 w-10 shrink-0 rounded-full transition-colors before:absolute before:-inset-2.5 before:content-[''] ${
                    settings.savePhotosToAlbum ? 'bg-emerald-600' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
                      settings.savePhotosToAlbum ? 'left-[18px]' : 'left-0.5'
                    }`}
                  />
                </button>
              </div>
              <button
                type="button"
                onClick={() => setWhatsNewOpen(true)}
                className="flex w-full items-center justify-between py-3 text-left transition-colors hover:text-slate-100"
              >
                <span className="flex items-center gap-2.5">
                  <Sparkles size={15} strokeWidth={1.75} className="text-emerald-400" />
                  <span className="text-sm text-slate-200">What&apos;s new</span>
                </span>
                <ChevronRight size={16} strokeWidth={1.75} className="text-slate-500" />
              </button>
              <button
                type="button"
                onClick={() => setDevNotesOpen(true)}
                className="flex w-full items-center justify-between py-3 text-left transition-colors hover:text-slate-100"
              >
                <span className="flex items-center gap-2">
                  <span className="text-sm text-slate-200">Dev Notes</span>
                  {openNoteCount != null && openNoteCount > 0 && (
                    <span className="rounded-full bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-300">
                      {openNoteCount}
                    </span>
                  )}
                </span>
                <ChevronRight size={16} strokeWidth={1.75} className="text-slate-500" />
              </button>
              <ExportDataButton />
              <a
                href="/ios/"
                className="flex w-full items-center justify-between py-3 transition-colors hover:text-slate-100"
              >
                <span className="text-sm text-slate-200">Check for iOS updates</span>
                <ChevronRight size={16} strokeWidth={1.75} className="text-slate-500" />
              </a>
            </div>
          </section>

          {/*
            Account section (#120 Phase E). Only renders when auth is
            actually configured — in single-user fallback mode there's
            no session to sign out of, so the section would just be
            noise. Shows the signed-in email so Joe can confirm which
            account the JWT belongs to before signing out.
          */}
          {configured && user && (
            <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5">
              <h2 className="text-sm font-semibold tracking-tight text-slate-100">Account</h2>
              <div className="mt-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[11px] uppercase tracking-wide text-slate-500">Signed in as</p>
                  <p className="mt-0.5 truncate text-sm text-slate-200">{user.email ?? user.id}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  disabled={signingOut}
                  className="flex shrink-0 items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <LogOut size={14} strokeWidth={1.75} />
                  {signingOut ? 'Signing out…' : 'Sign out'}
                </button>
              </div>
            </section>
          )}

          <p className="text-center text-[11px] text-slate-600">Saved automatically on this device.</p>

          <BuildInfo />
        </div>
      </div>

      {devNotesOpen && <DevNotesModal onClose={() => setDevNotesOpen(false)} />}
      {whatsNewOpen && <WhatsNewModal onClose={() => setWhatsNewOpen(false)} />}
    </div>
  )
}

/**
 * Tiny build-info footer (devnote #40). Shows app version, short commit
 * SHA, and the build timestamp so Joe can verify which deploy his PWA is
 * running. Three affordances:
 *  - Tap the version line: copy a full info string to the clipboard for
 *    pasting into bug reports.
 *  - Tap "Reload to update": ask the service worker for a fresh
 *    registration and force-reload the page (busts the SW cache without
 *    needing to force-quit Safari).
 */
function BuildInfo() {
  const [copied, setCopied] = useState(false)
  const [reloading, setReloading] = useState(false)
  const sha = __BUILD_SHA__
  const time = __BUILD_TIME__
  const version = __APP_VERSION__
  const display = `v${version} · ${sha} · ${formatBuildTime(time)}`
  // Clipboard copy retains BOTH the human-readable EST stamp and the raw
  // UTC ISO so the recipient (or future Joe) has the precise instant
  // regardless of their reading timezone.
  const fullInfo = `Calorie Tracker v${version}\ncommit: ${sha}\nbuilt: ${formatBuildTime(time)} (${time})\nUA: ${navigator.userAgent}`

  async function copy() {
    try {
      await navigator.clipboard.writeText(fullInfo)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard can be blocked in PWA WebKit; fall back to logging so
      // Joe can grab it from the Web Inspector if he's plugged in.
      console.log(fullInfo)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }
  }

  async function reload() {
    setReloading(true)
    // Canonical "force update now" sequence (devnote #50). The previous
    // version called `update()` then immediately reloaded — but the new
    // SW landed in `waiting` and the reload ran under the OLD SW, so
    // nothing changed until a second click. Now we either:
    //   (a) wait for a freshly-installing SW to finish, then reload
    //       once it takes over (`controllerchange`), or
    //   (b) if there's a `waiting` SW already, ditto, or
    //   (c) if there's no SW work to do, just reload.
    //
    // The reload-on-controllerchange listener also catches the case
    // where workbox's `skipWaiting + clientsClaim` finishes the
    // hand-off mid-flight, so we never reload under a stale controller.
    if (!('serviceWorker' in navigator)) {
      location.reload()
      return
    }
    let didReload = false
    const reloadOnce = () => {
      if (didReload) return
      didReload = true
      location.reload()
    }
    navigator.serviceWorker.addEventListener('controllerchange', reloadOnce, {
      once: true,
    })
    try {
      const reg = await navigator.serviceWorker.getRegistration()
      if (!reg) {
        reloadOnce()
        return
      }
      await reg.update()
      // Already-waiting SW: nudge it to take over.
      if (reg.waiting) return
      // Currently-installing SW: wait for it to enter `installed` state,
      // at which point clientsClaim will trigger controllerchange.
      if (reg.installing) {
        const installing = reg.installing
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && !navigator.serviceWorker.controller) {
            reloadOnce()
          }
        })
        return
      }
      // No new SW to swap in — reload anyway so any HTTP-cached pages
      // refresh and Joe sees a deterministic action.
      reloadOnce()
    } catch {
      reloadOnce()
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-center gap-2 pt-2 text-[10px] text-slate-600">
      <button
        type="button"
        onClick={() => void copy()}
        title="Tap to copy full build info"
        className="rounded px-1.5 py-0.5 font-mono tabular-nums hover:bg-slate-900 hover:text-slate-400"
      >
        {copied ? 'copied' : display}
      </button>
      <button
        type="button"
        onClick={() => void reload()}
        disabled={reloading}
        className="flex items-center gap-1 rounded px-1.5 py-0.5 uppercase tracking-wide hover:bg-slate-900 hover:text-slate-400 disabled:opacity-50"
      >
        <RefreshCw size={10} strokeWidth={1.75} className={reloading ? 'animate-spin' : ''} />
        {reloading ? 'reloading' : 'reload to update'}
      </button>
    </div>
  )
}

/**
 * Render the build instant in America/New_York so Joe sees the same
 * timezone he actually works in (per his "stamp it in EST" ask).
 *
 * Important: we use INDIVIDUAL component options (year/month/day/hour/
 * minute/timeZoneName) — NOT the `dateStyle`/`timeStyle` shorthands.
 * iOS Safari has a known bug where combining `dateStyle`/`timeStyle`
 * with `timeZoneName` throws a TypeError, which silently fell into the
 * UTC fallback (this is what Joe was seeing — "13:09 UTC"). Explicit
 * options work everywhere.
 */
function formatBuildTime(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: '2-digit',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(d)
  } catch {
    // Last-resort fallback if Intl is broken in this engine. Compute the
    // EST/EDT label by hand from the offset and tag the timestamp so we
    // never silently revert to UTC the way the previous fallback did.
    const offsetMin = -getNyOffsetMinutes(d)
    const shifted = new Date(d.getTime() - offsetMin * 60_000)
    const pad = (n: number) => String(n).padStart(2, '0')
    const tz = offsetMin === -240 ? 'EDT' : offsetMin === -300 ? 'EST' : `UTC${offsetMin >= 0 ? '+' : ''}${offsetMin / 60}`
    return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())} ${tz}`
  }
}

/** Best-effort America/New_York UTC offset in minutes (negative). Uses
 *  Intl when available; otherwise a coarse March–November = EDT (-240)
 *  vs winter = EST (-300) heuristic that's accurate within ±2 weeks of
 *  the DST transitions. Only ever invoked when Intl's primary path
 *  threw, so the heuristic is acceptable. */
function getNyOffsetMinutes(d: Date): number {
  try {
    const utc = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(d)
    const parts: Record<string, string> = {}
    for (const p of utc) parts[p.type] = p.value
    const ny = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    )
    return Math.round((d.getTime() - ny) / 60_000)
  } catch {
    const m = d.getUTCMonth() + 1
    return m >= 3 && m <= 10 ? 240 : 300
  }
}

/**
 * Model selector — uses the shared <Dropdown> component (devnote #58
 * extracted what had been an inline implementation here). Empty value
 * = "Server default". A saved value not in the preset list (custom
 * OpenRouter id set via dev tooling) is preserved as a labelled
 * "(custom)" option at the top so visiting Settings doesn't reset it.
 */
function ModelField({
  label,
  value,
  presets,
  onChange,
}: {
  label: string
  value: string
  presets: string[]
  onChange: (v: string) => void
}) {
  const labelId = `model-${label.replace(/\s+/g, '-').toLowerCase()}-label`
  const isCustom = value !== '' && !presets.includes(value)

  const options: DropdownOption[] = [
    { value: '', label: 'Server default' },
  ]
  if (isCustom) options.push({ value, label: `${value} (custom)` })
  for (const p of presets) options.push({ value: p, label: p.split('/')[1] ?? p })

  return (
    <div className="grid min-w-0 gap-1.5">
      <span id={labelId} className="text-[11px] uppercase tracking-wide text-slate-500">
        {label}
      </span>
      <Dropdown
        value={value}
        options={options}
        onChange={onChange}
        ariaLabelledBy={labelId}
      />
    </div>
  )
}

function NumberField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (v: number) => void
}) {
  return (
    <label className="grid min-w-0 gap-1.5">
      <span className="text-[11px] uppercase tracking-wide text-slate-500">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        // w-full + min-w-0 fixes the Daily-Targets row blowing out its
        // grid cell on iOS (devnote #39). Native number-input width was
        // ignoring the column width without these.
        className="w-full min-w-0 rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-sm tabular-nums text-slate-100 focus:border-slate-600 focus:outline-none"
      />
    </label>
  )
}

/**
 * Like NumberField but for optional profile fields: renders empty when the
 * value is null and emits null when the input is cleared (so an un-filled BMR
 * field stays "unknown" rather than defaulting to 0).
 */
function NullableNumberField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number | null
  onChange: (v: number | null) => void
}) {
  return (
    <label className="grid min-w-0 gap-1.5">
      <span className="text-[11px] uppercase tracking-wide text-slate-500">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        value={value ?? ''}
        onChange={(e) => {
          const t = e.target.value.trim()
          onChange(t === '' ? null : Number(t))
        }}
        className="w-full min-w-0 rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-sm tabular-nums text-slate-100 focus:border-slate-600 focus:outline-none"
      />
    </label>
  )
}
