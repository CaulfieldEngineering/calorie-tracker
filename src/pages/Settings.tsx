export function SettingsPage() {
  return (
    <div className="flex h-full flex-col">
      <header className="safe-top border-b border-slate-800 bg-slate-950/80 px-4 py-3 backdrop-blur">
        <h1 className="text-base font-semibold">Settings</h1>
      </header>

      <div className="flex-1 overflow-y-auto px-3 py-4">
        <div className="mx-auto max-w-2xl space-y-4">
          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
            <h2 className="text-sm font-semibold">AI</h2>
            <p className="mt-1 text-xs text-slate-400">
              API keys live on the server (Vercel env vars). This screen is for
              user-facing prefs only.
            </p>
            <div className="mt-3 grid gap-3 text-sm">
              <label className="grid gap-1">
                <span className="text-xs text-slate-400">Reasoning model</span>
                <input
                  defaultValue="anthropic/claude-sonnet-4.6"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </label>
              <label className="grid gap-1">
                <span className="text-xs text-slate-400">Vision model</span>
                <input
                  defaultValue="google/gemini-2.5-flash"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </label>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
            <h2 className="text-sm font-semibold">Targets</h2>
            <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
              <label className="grid gap-1">
                <span className="text-xs text-slate-400">Daily kcal</span>
                <input
                  type="number"
                  defaultValue={2200}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </label>
              <label className="grid gap-1">
                <span className="text-xs text-slate-400">Protein (g)</span>
                <input
                  type="number"
                  defaultValue={160}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </label>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
