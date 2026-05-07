import { createDevNote } from './api'

/**
 * Auto-report bugs on any uncaught app error (devnote #20).
 *
 * Hooks into `window.error` (synchronous JS errors) and
 * `window.unhandledrejection` (promise rejections that nothing caught) and
 * files a devnote so Joe sees the failure even if he never noticed it
 * in-app. We send-and-forget — the reporter must never throw or it would
 * recurse.
 *
 * Design choices:
 *  - Suppress duplicates: same (message, file, line, column) reported
 *    inside DEDUPE_MS counts as one report. Without this, a render-loop
 *    error would spam dozens of devnotes.
 *  - Suppress in dev unless explicitly enabled: noise during local hot
 *    reloads is just churn. Toggle by setting localStorage.dev_report=1.
 *  - Best-effort only: a network failure during reporting is silently
 *    discarded. The user still sees the original error in their UI; we
 *    just couldn't file the ticket.
 */
const DEDUPE_MS = 60_000
const recent = new Map<string, number>()

function shouldReport(key: string): boolean {
  const now = Date.now()
  const last = recent.get(key)
  if (last && now - last < DEDUPE_MS) return false
  recent.set(key, now)
  // Trim to keep the map bounded.
  if (recent.size > 50) {
    for (const [k, t] of recent) if (now - t > DEDUPE_MS) recent.delete(k)
  }
  return true
}

function isDev(): boolean {
  return import.meta.env?.DEV === true
}

function devReportingEnabled(): boolean {
  try {
    return localStorage.getItem('dev_report') === '1'
  } catch {
    return false
  }
}

async function report(title: string, description: string) {
  try {
    await createDevNote({
      title: title.slice(0, 200),
      description: description.slice(0, 4000),
      type: 'bug',
      severity: 'medium',
      page: typeof location !== 'undefined' ? location.pathname : undefined,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
      source: 'manual',
    })
  } catch {
    // The bug reporter must never raise. Silently drop on failure — the
    // user is already dealing with the original error.
  }
}

export function installErrorReporter(): () => void {
  if (isDev() && !devReportingEnabled()) {
    return () => {}
  }

  const onError = (event: ErrorEvent) => {
    const msg = event.message ?? String(event.error ?? 'unknown error')
    const key = `${msg}|${event.filename ?? ''}|${event.lineno ?? ''}|${event.colno ?? ''}`
    if (!shouldReport(key)) return
    const stack = event.error instanceof Error ? event.error.stack ?? '' : ''
    const description = [
      `Auto-reported uncaught error.`,
      ``,
      `Message: ${msg}`,
      event.filename ? `Source: ${event.filename}:${event.lineno}:${event.colno}` : '',
      stack ? `Stack:\n${stack}` : '',
    ]
      .filter(Boolean)
      .join('\n')
    void report(`Auto: ${msg}`, description)
  }

  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason
    const msg =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string'
          ? reason
          : JSON.stringify(reason)?.slice(0, 200) ?? 'unhandled promise rejection'
    const key = `rejection|${msg}`
    if (!shouldReport(key)) return
    const stack = reason instanceof Error ? reason.stack ?? '' : ''
    const description = [
      `Auto-reported unhandled promise rejection.`,
      ``,
      `Reason: ${msg}`,
      stack ? `Stack:\n${stack}` : '',
    ]
      .filter(Boolean)
      .join('\n')
    void report(`Auto: ${msg}`, description)
  }

  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onRejection)

  return () => {
    window.removeEventListener('error', onError)
    window.removeEventListener('unhandledrejection', onRejection)
  }
}
