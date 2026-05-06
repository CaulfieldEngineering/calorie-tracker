import { useEffect, useState } from 'react'
import { loadSettings, saveSettings, type UserSettings } from '../lib/settings'
import { PageHeader } from '../components/PageHeader'
import { DevNotesPanel } from '../components/DevNotesPanel'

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

  useEffect(() => {
    saveSettings(settings)
  }, [settings])

  function update<K extends keyof UserSettings>(key: K, value: UserSettings[K]) {
    setSettings((s) => ({ ...s, [key]: value }))
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Settings" />

      <div className="flex-1 overflow-y-auto px-4 py-6 md:px-6">
        <div className="mx-auto max-w-3xl space-y-4">
          <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-5">
            <h2 className="text-sm font-semibold tracking-tight text-slate-100">AI</h2>
            <p className="mt-1 text-xs text-slate-500">
              Leave blank for the server default. Paste any{' '}
              <a
                href="https://openrouter.ai/models"
                target="_blank"
                rel="noreferrer"
                className="text-slate-300 underline decoration-slate-700 hover:decoration-slate-500"
              >
                OpenRouter model id
              </a>
              .
            </p>

            <div className="mt-4 grid gap-5 text-sm">
              <ModelField
                label="Reasoning model"
                value={settings.reasoningModel}
                presets={REASONING_PRESETS}
                onChange={(v) => update('reasoningModel', v)}
              />
              <ModelField
                label="Vision model"
                value={settings.visionModel}
                presets={VISION_PRESETS}
                onChange={(v) => update('visionModel', v)}
              />
            </div>
          </section>

          <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-5">
            <h2 className="text-sm font-semibold tracking-tight text-slate-100">Daily targets</h2>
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

          <DevNotesPanel />

          <p className="text-center text-[11px] text-slate-600">Saved automatically on this device.</p>
        </div>
      </div>
    </div>
  )
}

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
  return (
    <div className="grid gap-2">
      <label className="grid gap-1.5">
        <span className="text-[11px] uppercase tracking-wide text-slate-500">{label}</span>
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="server default"
          className="rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none"
        />
      </label>
      <div className="flex flex-wrap gap-1.5">
        {presets.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => onChange(p)}
            className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${
              value === p
                ? 'border-slate-600 bg-slate-800 text-slate-100'
                : 'border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700 hover:text-slate-200'
            }`}
          >
            {p.split('/')[1] ?? p}
          </button>
        ))}
      </div>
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
    <label className="grid gap-1.5">
      <span className="text-[11px] uppercase tracking-wide text-slate-500">{label}</span>
      <input
        type="number"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-sm tabular-nums text-slate-100 focus:border-slate-600 focus:outline-none"
      />
    </label>
  )
}
