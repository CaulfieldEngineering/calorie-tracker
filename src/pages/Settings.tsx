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

      <div className="flex-1 overflow-y-auto px-3 py-4">
        <div className="mx-auto max-w-2xl space-y-4">
          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
            <h2 className="text-sm font-semibold">AI</h2>
            <p className="mt-1 text-xs text-slate-400">
              Leave blank to use the server default. Paste any{' '}
              <a
                href="https://openrouter.ai/models"
                target="_blank"
                rel="noreferrer"
                className="text-sky-400 underline"
              >
                OpenRouter model id
              </a>
              .
            </p>

            <div className="mt-3 grid gap-4 text-sm">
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

          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
            <h2 className="text-sm font-semibold">Daily targets</h2>
            <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
              <label className="grid gap-1">
                <span className="text-xs text-slate-400">Calories</span>
                <input
                  type="number"
                  value={settings.dailyKcal}
                  onChange={(e) => update('dailyKcal', Number(e.target.value))}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </label>
              <label className="grid gap-1">
                <span className="text-xs text-slate-400">Protein (g)</span>
                <input
                  type="number"
                  value={settings.dailyProteinG}
                  onChange={(e) => update('dailyProteinG', Number(e.target.value))}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </label>
            </div>
          </section>

          <DevNotesPanel />

          <p className="text-center text-xs text-slate-500">Settings saved automatically on this device.</p>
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
      <label className="grid gap-1">
        <span className="text-xs text-slate-400">{label}</span>
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="(server default)"
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 placeholder:text-slate-500"
        />
      </label>
      <div className="flex flex-wrap gap-1.5">
        {presets.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => onChange(p)}
            className={`rounded-full px-2.5 py-1 text-[11px] ${
              value === p
                ? 'bg-sky-600 text-white'
                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            {p.split('/')[1] ?? p}
          </button>
        ))}
      </div>
    </div>
  )
}
