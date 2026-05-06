import { useRef } from 'react'

interface Props {
  onFiles: (files: FileList) => void
}

export function AttachButton({ onFiles }: Props) {
  const ref = useRef<HTMLInputElement>(null)

  return (
    <>
      <button
        type="button"
        onClick={() => ref.current?.click()}
        aria-label="Attach photo"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-700 bg-slate-900 text-xl text-slate-300 hover:bg-slate-800"
      >
        +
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
