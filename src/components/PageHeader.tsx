import { useState, type ReactNode } from 'react'
import { DevNoteModal } from './DevNoteModal'

interface Props {
  title: string
  /** Optional content rendered below the title (filters, tabs, etc.) */
  children?: ReactNode
}

export function PageHeader({ title, children }: Props) {
  const [open, setOpen] = useState(false)

  return (
    <>
      <header className="safe-top border-b border-slate-800 bg-slate-950/80 px-4 py-3 backdrop-blur">
        <div className="flex items-center justify-between">
          <h1 className="text-base font-semibold">{title}</h1>
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Report bug or feature"
            className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            title="Report bug / feature"
          >
            <span className="text-base">🐛</span>
          </button>
        </div>
        {children}
      </header>
      {open && <DevNoteModal onClose={() => setOpen(false)} />}
    </>
  )
}
