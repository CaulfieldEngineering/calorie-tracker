import { useState } from 'react'
import { Bug } from 'lucide-react'
import { DevNoteModal } from './DevNoteModal'

/**
 * Standalone bug-report button + modal (devnote #91). Originally
 * lived inside PageHeader as the only desktop content of a near-empty
 * sub-bar; extracted so the mobile PageHeader and the DesktopNav can
 * both render it without duplicating modal-open state. Each instance
 * owns its own modal state — only one is rendered per breakpoint, so
 * there's no risk of two modals fighting.
 */
export function BugReportButton({ className = '' }: { className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Report bug or feature"
        title="Report bug / feature"
        // Touch target (#156): the visible button is 32px (h-8 w-8) but
        // the invisible before: overlay extends the hit area 6px on every
        // side → 44px, Apple's minimum. Visual design unchanged.
        className={`relative flex h-8 w-8 items-center justify-center rounded-md text-slate-500 transition-colors before:absolute before:-inset-1.5 hover:bg-slate-800/60 hover:text-slate-200 ${className}`}
      >
        <Bug size={16} strokeWidth={1.75} />
      </button>
      {open && <DevNoteModal onClose={() => setOpen(false)} />}
    </>
  )
}
