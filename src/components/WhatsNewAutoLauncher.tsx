import { useEffect, useState } from 'react'
import { WhatsNewModal } from './WhatsNewModal'
import { getChangelog } from '../lib/api'

/**
 * #144 — first-launch-after-update auto-popup.
 *
 * On mount, compares the current build SHA (Vite-injected
 * `__BUILD_SHA__`) against the value stored in localStorage. Three
 * cases:
 *
 *  1. Nothing stored. First time this device sees the app — stamp
 *     the current SHA + timestamp and stay silent. New users don't
 *     get hit with a popup they have no context for.
 *
 *  2. Stored SHA === current SHA. Same build — no popup. This is
 *     the steady-state hot-path: every session re-open hits this
 *     branch and bails after one cheap localStorage read.
 *
 *  3. Stored SHA !== current SHA. The app just updated. Fetch the
 *     changelog and open the modal ONLY if there is genuinely new
 *     user-facing content since the stored timestamp. If there is
 *     nothing new (or the fetch fails), silently advance the stored
 *     {sha, ts} and stay quiet — never pop a "nothing new" popup
 *     (that false-positive on every deploy was the whole problem:
 *     a build-SHA change is not the same as a user-facing change).
 *     On dismiss, update the stored {sha, ts} to current.
 *
 * Skipped entirely on the /login and /auth/callback routes so a
 * fresh sign-in flow isn't decorated with a popup the user has no
 * context for. Once they're inside the authenticated shell the
 * popup fires on the next render.
 *
 * The component renders nothing visible until the SHA-mismatch case
 * fires the modal.
 */

const STORAGE_KEY = 'caltracker.changelogLastSeen.v1'

interface StoredState {
  sha: string
  ts: string
}

function loadStored(): StoredState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredState>
    if (typeof parsed.sha !== 'string' || typeof parsed.ts !== 'string') {
      return null
    }
    return { sha: parsed.sha, ts: parsed.ts }
  } catch {
    return null
  }
}

function persistStored(state: StoredState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Quota / privacy mode — swallow. The popup will just re-fire
    // next session, which is harmless.
  }
}

export function WhatsNewAutoLauncher() {
  const [openWithSince, setOpenWithSince] = useState<string | null>(null)

  useEffect(() => {
    const currentSha = __BUILD_SHA__
    const stored = loadStored()
    if (!stored) {
      // First-ever load on this device. Don't pop — just stamp.
      persistStored({ sha: currentSha, ts: new Date().toISOString() })
      return
    }
    if (stored.sha === currentSha) {
      // Steady state — nothing to show.
      return
    }
    // SHA changed since last visit. Don't pop on the SHA change alone —
    // check whether the changelog actually has entries newer than the
    // last-seen timestamp first. Only show the modal if there's real
    // new content; otherwise advance the marker silently.
    let cancelled = false
    getChangelog()
      .then((rows) => {
        if (cancelled) return
        const hasNew = rows.some((r) => r.createdAt > stored.ts)
        if (hasNew) {
          setOpenWithSince(stored.ts)
        } else {
          persistStored({ sha: currentSha, ts: new Date().toISOString() })
        }
      })
      .catch(() => {
        if (cancelled) return
        // Fetch failed — never pop a possibly-empty modal. Advance the
        // marker so a transient error doesn't leave us re-checking on
        // every load this build.
        persistStored({ sha: currentSha, ts: new Date().toISOString() })
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (openWithSince == null) return null

  return (
    <WhatsNewModal
      since={openWithSince}
      title="What's new since your last visit"
      onClose={() => {
        persistStored({ sha: __BUILD_SHA__, ts: new Date().toISOString() })
        setOpenWithSince(null)
      }}
    />
  )
}
