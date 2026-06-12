import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronRight, LogOut, RefreshCw } from 'lucide-react'
import { loadSettings, saveSettings, type UserSettings } from '../lib/settings'
import { listDevNotes } from '../lib/api'
import { PageHeader } from '../components/PageHeader'
import { DevNotesModal } from '../components/DevNotesModal'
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
  const [openNoteCount, setOpenNoteCount] = useState<number | null>(null)
  const { user, configured, signOut } = useAuth()
  const navigate = useNavigate()
  const [signingOut, setSigningOut] = useState(false)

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

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Settings" />

      <div className="flex-1 overflow-y-auto px-4 py-6 md:px-6">
        <div className="mx-auto max-w-3xl space-y-4">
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

          <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5">
            <h2 className="text-sm font-semibold tracking-tight text-slate-100">Daily Targets</h2>
            <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <NumberField
                label="Calories"
                value={settings.dailyKcal}
                onChange={(v) => update('dailyKcal', v)}
              />
              <NumberField
                label="Protein (g)"
                value={settings.dailyProteinG}
                onChange={(v) => update('dailyProteinG', v)}
              />
            </div>
          </section>

          {/*
            Dev Notes was an inline section with a filter, copy-as-md
            button, and the full list of notes — too much chrome on a
            settings page. It's now behind this row trigger; tap to open
            the centered DevNotesModal (devnote #53). Optional badge
            shows the open-note count once it's loaded.
          */}
          <button
            type="button"
            onClick={() => setDevNotesOpen(true)}
            className="flex w-full items-center justify-between rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 text-left transition-colors hover:border-slate-700 hover:bg-slate-900/60 sm:p-5"
          >
            <span className="flex items-center gap-2">
              <span className="text-sm font-semibold tracking-tight text-slate-100">
                Dev Notes
              </span>
              {openNoteCount != null && openNoteCount > 0 && (
                <span className="rounded-full bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-300">
                  {openNoteCount}
                </span>
              )}
            </span>
            <ChevronRight size={16} strokeWidth={1.75} className="text-slate-500" />
          </button>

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

          {/* OTA install page for the sideloaded iOS shell. Plain same-origin
              navigation so it works in browser, PWA, and the native WebView;
              the install page has a "Back to app" link for the return trip. */}
          <p className="text-center">
            <a
              href="/ios/"
              className="text-[11px] text-slate-500 underline decoration-slate-700 underline-offset-2 transition-colors hover:text-slate-300"
            >
              Check for iOS updates
            </a>
          </p>

          <BuildInfo />
        </div>
      </div>

      {devNotesOpen && <DevNotesModal onClose={() => setDevNotesOpen(false)} />}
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
