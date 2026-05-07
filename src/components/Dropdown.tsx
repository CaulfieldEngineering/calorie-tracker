import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'

export interface DropdownOption {
  value: string
  label: string
}

interface Props {
  value: string
  options: DropdownOption[]
  onChange: (v: string) => void
  /** When the trigger has no separate <label>, set this for the screen
   *  reader. If both are provided, ariaLabelledBy takes precedence. */
  ariaLabel?: string
  ariaLabelledBy?: string
  /** Compact (default) for inline use; comfortable for form fields. */
  size?: 'compact' | 'comfortable'
  /** Width strategy. `full` for form fields, `auto` for inline filter
   *  controls that should hug their content. */
  width?: 'full' | 'auto'
  /** Extra classes on the wrapper — handy for grid alignment. */
  className?: string
}

/**
 * Custom dropdown component used by ModelField (Settings) and the
 * Meals-page sort filter (devnote #57 / #58).
 *
 * Why custom over native `<select>`: on iOS PWA standalone the native
 * picker animation overlapped our custom chevron overlay leaving a
 * transient blob over the first option. This implementation has no
 * opacity transitions and the panel is unmounted entirely when closed
 * — there's no stale layer for iOS to leave hanging.
 *
 * Accessibility: trigger is `role="button"` (default for <button>) +
 * `aria-haspopup="listbox" + aria-expanded`. Open panel is
 * `role="listbox"` with each option `role="option" + aria-selected`.
 * Closes on outside click + Escape.
 */
export function Dropdown({
  value,
  options,
  onChange,
  ariaLabel,
  ariaLabelledBy,
  size = 'comfortable',
  width = 'full',
  className = '',
}: Props) {
  const [open, setOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)

  const selected = options.find((o) => o.value === value)
  const labelText = selected?.label ?? options[0]?.label ?? ''

  useEffect(() => {
    if (!open) return
    const onDocClick = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  function pick(v: string) {
    onChange(v)
    setOpen(false)
  }

  const triggerPadding = size === 'compact' ? 'px-2.5 py-1' : 'px-3 py-2'
  const triggerText = size === 'compact' ? 'text-xs' : 'text-sm'
  const widthClass = width === 'full' ? 'w-full' : 'w-auto'

  return (
    <div ref={wrapperRef} className={`relative ${widthClass} ${className}`}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabelledBy ? undefined : ariaLabel}
        aria-labelledby={ariaLabelledBy}
        onClick={() => setOpen((v) => !v)}
        className={`flex ${widthClass} items-center justify-between gap-2 rounded-md border border-slate-700 bg-slate-900 ${triggerPadding} text-left ${triggerText} text-slate-100 focus:border-slate-500 focus:outline-none`}
      >
        <span className="truncate">{labelText}</span>
        <ChevronDown
          size={size === 'compact' ? 12 : 14}
          strokeWidth={1.75}
          className={`shrink-0 text-slate-500 transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      {open && (
        // Panel is UNMOUNTED entirely when closed. No opacity / display
        // transitions — that's what made the previous native-select +
        // chevron overlay leave a transient blob on iOS PWA.
        <ul
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 right-0 top-full z-20 mt-1 max-h-60 overflow-y-auto rounded-md border border-slate-700 bg-slate-900 py-1 shadow-lg"
        >
          {options.map((opt) => {
            const isSelected = opt.value === value
            return (
              <li key={opt.value || '__empty__'}>
                <button
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => pick(opt.value)}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors ${
                    isSelected
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-200 hover:bg-slate-800/60'
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  {isSelected && (
                    <Check size={14} strokeWidth={2} className="shrink-0 text-slate-400" aria-hidden="true" />
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
