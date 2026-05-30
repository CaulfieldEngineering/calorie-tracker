import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { supabase, supabaseConfigured } from '../lib/supabase-client'

/**
 * Auth context (devnote #120 Phase E).
 *
 * Wraps the React tree so any page can read `{ user, session,
 * loading, configured }` and call `signInWithMagicLink(email)` /
 * `signOut()`. The single supabase-js client subscription lives
 * here; pages never touch supabase.auth directly.
 *
 * When VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY aren't
 * configured, `configured` is false and the provider is a no-op:
 * AuthGate sees this and lets every route through, so the live
 * app stays on its pre-#120 single-user behaviour until Joe adds
 * the env vars.
 */

interface AuthContextValue {
  user: User | null
  session: Session | null
  /** True while we're still figuring out the initial session (so
   *  AuthGate can splash instead of redirecting too eagerly). */
  loading: boolean
  /** False when the supabase client isn't initialised — e.g. env
   *  vars missing. AuthGate treats this as "don't gate anything".
   *  Login page surfaces a friendly explanation in this state. */
  configured: boolean
  /** Send a magic-link email to the given address. Resolves with
   *  `{ error }` (matches supabase-js's own shape) so callers can
   *  show inline errors without unwrapping a try/catch. */
  signInWithMagicLink: (email: string) => Promise<{ error: Error | null }>
  /** Sign the current user out + clear the local session. Safe to
   *  call when no one's signed in (no-op). */
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  // `loading` starts true so the first render after mount shows a
  // splash instead of bouncing the user to /login while supabase
  // is still re-hydrating the persisted session from localStorage.
  const [loading, setLoading] = useState<boolean>(supabaseConfigured)

  useEffect(() => {
    if (!supabase) return
    let cancelled = false
    // Pull the initial session (re-hydrated from localStorage by
    // supabase-js on construction). After this resolves we know
    // whether the user is signed in and can stop blocking on the
    // splash state.
    supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return
      setSession(data.session)
      setLoading(false)
    })
    // Subscribe for the full lifetime of the provider. The
    // listener fires on sign-in, sign-out, token-refresh, and
    // when supabase-js auto-recovers from a stale token.
    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next)
    })
    return () => {
      cancelled = true
      sub.subscription.unsubscribe()
    }
  }, [])

  const signInWithMagicLink = useCallback(async (email: string) => {
    if (!supabase) return { error: new Error('Auth is not configured.') }
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        // Redirect back to the same origin's /auth/callback so the
        // PWA can finalise the session and route the user home.
        emailRedirectTo: `${window.location.origin}/auth/callback`,
      },
    })
    return { error: error ? new Error(error.message) : null }
  }, [])

  const signOut = useCallback(async () => {
    if (!supabase) return
    await supabase.auth.signOut()
    // The onAuthStateChange listener above will clear session.
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      user: session?.user ?? null,
      session,
      loading,
      configured: supabaseConfigured,
      signInWithMagicLink,
      signOut,
    }),
    [session, loading, signInWithMagicLink, signOut],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components -- hook intentionally colocated with provider; cost is a manual reload after editing this file in dev.
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth() must be called inside <AuthProvider>')
  return ctx
}
