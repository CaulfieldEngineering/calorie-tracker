import { useState, type ReactNode } from 'react'
import { Bug } from 'lucide-react'
import { DevNoteModal } from './DevNoteModal'

interface Props {
  title: string
  /** Optional content rendered below the title (filters, tabs, etc.) */
  children?: ReactNode
  /** Hide the page-level title row on desktop where the top nav already names the section. */
  desktopHideTitle?: boolean
}

export function PageHeader({ title, children, desktopHideTitle = true }: Props) {
  const [open, setOpen] = useState(false)

  return (
    <>
      <header className="safe-top border-b border-slate-800/60 bg-slate-950/70 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 md:px-6">
          <h1
            className={`text-base font-semibold tracking-tight text-slate-100 ${
              desktopHideTitle ? 'md:sr-only' : ''
            }`}
          >
            {title}
          </h1>
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Report bug or feature"
            className="flex h-8 w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-800/60 hover:text-slate-200"
            title="Report bug / feature"
          >
            <Bug size={16} strokeWidth={1.75} />
          </button>
        </div>
        {children && (
          <div className="mx-auto max-w-6xl px-4 pb-3 md:px-6">{children}</div>
        )}
      </header>
      {open && <DevNoteModal onClose={() => setOpen(false)} />}
    </>
  )
}
