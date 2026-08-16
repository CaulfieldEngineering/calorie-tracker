import { useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { exportAllData } from '../lib/export-data'
import { reportError } from '../lib/errorReporter'

/**
 * Settings → App → "Export all data" row.
 *
 * Tap → fetch the full diary history → build two CSVs (per-day totals +
 * per-entry detail) → OS share sheet, or a plain download on browsers
 * without Web Share Level 2. All the logic lives in src/lib/export-data.ts;
 * this component is just the row, the spinner, and the outcome line.
 *
 * Follows the DiaryExportButton (#140) conventions: the share sheet is its
 * own confirmation, so the success line only renders on the download path
 * (where nothing else tells the user it worked).
 */
export function ExportDataButton() {
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  async function handleClick() {
    if (busy) return
    setBusy(true)
    setStatus(null)
    try {
      const res = await exportAllData()
      if (res.delivery === 'downloaded') {
        setStatus({
          kind: 'ok',
          text: `Downloaded ${res.entryCount} entries across ${res.dayCount} days (2 CSV files).`,
        })
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setStatus({ kind: 'err', text: `Export failed — ${msg.slice(0, 120)}` })
      void reportError(`data export failed: ${msg}`, { component: 'export-data' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="py-3">
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={busy}
        className="flex w-full items-center justify-between text-left transition-colors hover:text-slate-100 disabled:opacity-60"
      >
        <span className="min-w-0">
          <span className="flex items-center gap-2.5">
            {busy ? (
              <Loader2 size={15} strokeWidth={1.75} className="animate-spin text-slate-400" />
            ) : (
              <Download size={15} strokeWidth={1.75} className="text-slate-400" />
            )}
            <span className="text-sm text-slate-200">{busy ? 'Exporting…' : 'Export all data'}</span>
          </span>
          <span className="mt-0.5 block pl-[26px] text-xs text-slate-500">
            Your full diary as CSV — daily totals plus every entry. Opens in Excel.
          </span>
        </span>
      </button>
      {status && (
        <p
          role="status"
          className={`mt-2 pl-[26px] text-xs ${status.kind === 'ok' ? 'text-emerald-400' : 'text-rose-300'}`}
        >
          {status.text}
        </p>
      )}
    </div>
  )
}
