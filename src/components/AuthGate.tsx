import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'

/**
 * Route gate for pages that require auth (devnote #120 Phase E).
 *
 * Three branches:
 *   - !configured  → render children directly. Supabase env vars
 *                    aren't set yet, so the app falls back to
 *                    its pre-#120 single-user behaviour (server
 *                    serves data via service-role). This keeps
 *                    the live app working until Joe lands the
 *                    Vercel env vars.
 *   - loading      → quiet splash so we don't bounce the user to
 *                    /login while supabase is still re-hydrating
 *                    the persisted session from localStorage.
 *   - no user      → redirect to /login, preserving the intended
 *                    pathname in router state so the post-login
 *                    handoff can return us here.
 *   - signed in    → render children.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const { user, loading, configured } = useAuth()
  const location = useLocation()
  if (!configured) return <>{children}</>
  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-slate-500">
        Loading…
      </div>
    )
  }
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location }} />
  }
  return <>{children}</>
}
