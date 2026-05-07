import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { installErrorReporter } from './lib/errorReporter'
import { installViewportSync } from './lib/viewport'

// Pin layout height to window.innerHeight (devnote #18). Must run before
// the first React render so #root has --app-h set on initial paint.
installViewportSync()

// Auto-file devnotes on uncaught errors (devnote #20). No-op in local dev
// unless localStorage.dev_report=1 — see installErrorReporter for the why.
installErrorReporter()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
