import { useEffect, useRef, useState } from 'react'

interface Props {
  onFiles: (files: FileList) => void
}

export function AttachMenu({ onFiles }: Props) {
  const [open, setOpen] = useState(false)
  const cameraRef = useRef<HTMLInputElement>(null)
  const libraryRef = useRef<HTMLInputElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onClick(e: MouseEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
  }, [open])

  function handlePicked(e: React.ChangeEvent<HTMLInputElement>) {
    if (e.target.files?.length) onFiles(e.target.files)
    e.target.value = ''
    setOpen(false)
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Attach"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-700 bg-slate-900 text-xl text-slate-300 hover:bg-slate-800"
      >
        +
      </button>

      {open && (
        <div className="absolute bottom-12 left-0 z-10 w-44 overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-lg">
          <button
            type="button"
            onClick={() => cameraRef.current?.click()}
            className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm text-slate-100 hover:bg-slate-800"
          >
            <span>📷</span> Take photo
          </button>
          <button
            type="button"
            onClick={() => libraryRef.current?.click()}
            className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm text-slate-100 hover:bg-slate-800"
          >
            <span>🖼️</span> Photo library
          </button>
        </div>
      )}

      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handlePicked}
        className="hidden"
      />
      <input
        ref={libraryRef}
        type="file"
        accept="image/*"
        multiple
        onChange={handlePicked}
        className="hidden"
      />
    </div>
  )
}
