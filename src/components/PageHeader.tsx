import { type ReactNode } from 'react'
import { BugReportButton } from './BugReportButton'

interface Props {
  title: string
  /** Optional content rendered below the title (filters, tabs, etc.) */
  children?: ReactNode
  /** Hide the page-level title row on desktop where the top nav already names the section. */
  desktopHideTitle?: boolean
}

/**
 * Page-level header.
 *
 * Mobile (always rendered): translucent bar with the title on the
 * left, the bug-report button on the right, optional filter children
 * below. iOS frosted-glass style (devnote #47) — bg-slate-950/80 +
 * backdrop-blur.
 *
 * Desktop (devnote #91): the bug button lives in the top nav row
 * instead; the entire title bar collapses on md+ when there are no
 * filter children (no point in a near-empty bar). When children ARE
 * present (Diary range tabs, Meals search, etc.) the bar stays
 * visible because those controls need to live somewhere — but the
 * bug button is hidden via md:hidden so it doesn't duplicate the
 * nav-row one.
 */
export function PageHeader({ title, children, desktopHideTitle = true }: Props) {
  return (
    <header
      className={`safe-top border-b border-slate-800/60 bg-slate-950/80 backdrop-blur-sm ${
        !children ? 'md:hidden' : ''
      }`}
    >
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 md:px-6">
        <h1
          className={`text-base font-semibold tracking-tight text-slate-100 ${
            desktopHideTitle ? 'md:sr-only' : ''
          }`}
        >
          {title}
        </h1>
        <BugReportButton className="md:hidden" />
      </div>
      {children && (
        <div className="mx-auto max-w-6xl px-4 pb-3 md:px-6">{children}</div>
      )}
    </header>
  )
}
