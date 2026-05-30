import { useEffect } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'

/**
 * Magic-link return landing (devnote #120 Phase E).
 *
 * supabase-js's `detectSessionInUrl: true` option (set in
 * supabase-client.ts) handles the actual token exchange — by the
 * time React mounts here the session is already in localStorage
 * and the AuthContext's onAuthStateChange listener has fired. So
 * this component's only job is to clear the hash from the URL
 * and bounce the user home once `user` shows up.
 *
 * On error (no user after a moment), drop back to /login with a
 * generic message rather than getting stuck on a blank page.
 */
export function AuthCallbackPage() {
  const { user, loading } = useAuth()
  const navigate = useNavigate()

  useEffect(() => {
    // Strip the access_token / refresh_token / type fragments out
    // of the URL so a reload doesn't replay the flow. History
    // replaceState avoids a navigation entry.
    if (window.location.hash.length > 0) {
      window.history.replaceState({}, '', window.location.pathname + window.location.search)
    }
  }, [])

  useEffect(() => {
    if (loading) return
    if (user) navigate('/', { replace: true })
  }, [user, loading, navigate])

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-slate-500">
        Signing you in…
      </div>
    )
  }
  if (!user) {
    // No session after the loader settled — most likely a stale
    // link or the user opened the callback in a different
    // browser. Send them back to ask for a fresh one.
    return <Navigate to="/login" replace />
  }
  return null
}
