import { useState, type FormEvent } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'

/**
 * Magic-link sign-in page (devnote #120 Phase E).
 *
 * Single email input. On submit, supabase-js sends a one-time
 * link to the address; clicking it lands the user on
 * /auth/callback which finalises the session. supabase-js stores
 * the JWT in localStorage, the AuthContext picks it up via its
 * onAuthStateChange subscription, AuthGate then lets the user
 * through to the app.
 *
 * When env vars aren't configured (configured=false), we render a
 * read-only "auth not set up yet" notice instead of the form. The
 * live app still functions in service-role mode — this page is
 * just informational until Joe lands SUPABASE_ANON_KEY +
 * VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY in Vercel env vars.
 */
export function LoginPage() {
  const { user, configured, signInWithMagicLink } = useAuth()
  const [email, setEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [status, setStatus] = useState<
    { kind: 'idle' } | { kind: 'sent'; email: string } | { kind: 'error'; message: string }
  >({ kind: 'idle' })

  // If we're already signed in (e.g. user navigated to /login on
  // purpose), bounce them home so we don't show the form pointlessly.
  if (user) return <Navigate to="/" replace />

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (submitting) return
    const trimmed = email.trim()
    if (!trimmed) return
    setSubmitting(true)
    setStatus({ kind: 'idle' })
    const { error } = await signInWithMagicLink(trimmed)
    setSubmitting(false)
    if (error) {
      setStatus({ kind: 'error', message: error.message })
      return
    }
    setStatus({ kind: 'sent', email: trimmed })
  }

  return (
    <div className="flex h-full items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-5 rounded-lg border border-slate-800 bg-slate-900/60 p-6 shadow-xl">
        <header className="space-y-1 text-center">
          <h1 className="text-lg font-semibold tracking-tight text-slate-100">
            Sign in to Calorie Tracker
          </h1>
          <p className="text-xs text-slate-500">
            Enter your email — we'll send you a one-time link.
          </p>
        </header>

        {!configured && (
          <div className="rounded-md border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
            Auth isn't configured yet. Set <code className="rounded bg-slate-800 px-1 font-mono text-[0.85em]">VITE_SUPABASE_URL</code> and{' '}
            <code className="rounded bg-slate-800 px-1 font-mono text-[0.85em]">VITE_SUPABASE_ANON_KEY</code> in Vercel env vars,
            then redeploy. The app is currently running in single-user fallback mode.
          </div>
        )}

        {configured && status.kind === 'sent' && (
          <div className="rounded-md border border-emerald-900/60 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-300">
            Magic link sent to <span className="font-medium">{status.email}</span>. Check your inbox and tap the link to sign in.
          </div>
        )}

        {configured && status.kind === 'error' && (
          <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
            {status.message}
          </div>
        )}

        <form onSubmit={onSubmit} className="space-y-3">
          <label className="block text-xs text-slate-400">
            Email
            <input
              type="email"
              required
              autoComplete="email"
              autoCapitalize="off"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={!configured || submitting}
              className="mt-1 block w-full rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
              placeholder="you@example.com"
            />
          </label>
          <button
            type="submit"
            disabled={!configured || submitting || email.trim().length === 0}
            className="w-full rounded-md bg-slate-100 px-4 py-2.5 text-sm font-medium text-slate-900 transition-colors hover:bg-white disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
          >
            {submitting ? 'Sending…' : 'Send magic link'}
          </button>
        </form>
      </div>
    </div>
  )
}
