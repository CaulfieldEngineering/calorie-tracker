import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { startOutbox } from './lib/outbox'
import './lib/api'
import { startSettings } from './lib/settings'

startSettings()
startOutbox()

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
