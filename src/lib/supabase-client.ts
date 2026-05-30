/**
 * Browser-side Supabase client (devnote #120 Phase E).
 *
 * Initialised from Vite-injected env vars:
 *   VITE_SUPABASE_URL       — same project URL as the server uses
 *   VITE_SUPABASE_ANON_KEY  — PUBLIC anon key; safe to ship to the
 *                             browser. Distinct from
 *                             SUPABASE_SERVICE_ROLE_KEY which is
 *                             server-only and never reaches this
 *                             bundle.
 *
 * Both vars are REQUIRED for auth to activate. When either is
 * missing (e.g. Joe hasn't added them to Vercel yet), we export
 * `null` so the AuthContext can detect the unconfigured state and
 * the AuthGate stays permissive — the live app keeps working in
 * service-role mode exactly as it did before #120, just without
 * the user-scoped layer on top. Once env vars land, the next
 * deploy flips JWT mode on with no other code changes.
 *
 * Session persistence is delegated to supabase-js's built-in
 * localStorage adapter (auto-detects, auto-refreshes the JWT
 * before expiry). The AuthContext subscribes to the auth state
 * change stream to expose `{ user, session }` to React.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const URL_ = import.meta.env.VITE_SUPABASE_URL
const ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY

export const supabaseConfigured = !!(URL_ && ANON_KEY)

export const supabase: SupabaseClient | null = supabaseConfigured
  ? createClient(URL_!, ANON_KEY!, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storage: typeof window !== 'undefined' ? window.localStorage : undefined,
      },
    })
  : null

if (!supabaseConfigured && typeof window !== 'undefined') {
  console.warn(
    '[supabase-client] VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY not configured — auth is disabled, falling back to service-role mode (legacy single-user behaviour).',
  )
}

/**
 * Returns the current JWT from the active session, or null when
 * unauthenticated / unconfigured. Used by the api.ts request()
 * wrapper to attach `Authorization: Bearer <jwt>` to every fetch.
 *
 * Reads from supabase-js's in-memory cache when the session is
 * still valid; only hits the network when a refresh is due. Safe
 * to call from any code path.
 */
export async function getAccessToken(): Promise<string | null> {
  if (!supabase) return null
  try {
    const { data, error } = await supabase.auth.getSession()
    if (error) return null
    return data.session?.access_token ?? null
  } catch {
    return null
  }
}
