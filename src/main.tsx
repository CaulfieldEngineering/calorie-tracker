import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { installErrorReporter } from './lib/errorReporter'

// Auto-file devnotes on uncaught errors (devnote #20). No-op in local dev
// unless localStorage.dev_report=1 — see installErrorReporter for the why.
installErrorReporter()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
