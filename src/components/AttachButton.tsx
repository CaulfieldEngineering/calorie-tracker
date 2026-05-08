import { useRef } from 'react'
import { Plus } from 'lucide-react'

interface Props {
  onFiles: (files: FileList) => void
}

export function AttachButton({ onFiles }: Props) {
  const ref = useRef<HTMLInputElement>(null)

  return (
    <>
      <button
        type="button"
        // preventDefault on mousedown so a tap while the chat textarea
        // is focused doesn't blur it + close the keyboard before the
        // click fires (devnote #71 — same issue the Send button had).
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => ref.current?.click()}
        aria-label="Attach photo"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
      >
        <Plus size={18} strokeWidth={1.75} />
      </button>
      <input
        ref={ref}
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => {
          if (e.target.files?.length) onFiles(e.target.files)
          e.target.value = ''
        }}
        className="hidden"
      />
    </>
  )
}
