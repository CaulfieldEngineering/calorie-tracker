# Bug #200 — false soft-timeout banner coexists with a successful reply

**Status:** fixed (branch `fix/false-timeout-banner-200`)
**Class:** Watchdog / auto-continue / retry-loop interaction — the recurring
false-positive timeout banner. Prior art: **#146** (resolved) → #186/#187 →
#188/#189 → **#200**. See `docs/bug-patterns.md` §(3)A.
**Tracking:** auto-filed as DevNote **#200** by `reportError` when the
watchdog set its banner (the "reported automatically · bug #200" line in the
screenshot is that row's id).

## Symptom

A meal logs successfully and the AI's full reply renders —
`"Logged — 1,135 kcal, 53g protein… Your day totals: Calories: ~2,510 kcal,
Protein: ~128g…"` — and **immediately below it** a red banner reads:

> That took longer than expected. Your message went through — give it a
> moment, or send it again if you don't see a reply.
> *reported automatically · bug #200*

The banner contradicts the reply sitting right above it. Joe: *"it
successfully performs my requests, and responds, but reports an error."*

## Where the banner comes from

There is exactly **one** producer of that string: the **client's 120s
pending-watchdog** in `src/pages/Chat.tsx` (the effect keyed on `pending`).
It is *not* produced by the server. Grep confirms the only other occurrence
of the phrase is a comment in `api/chat.ts`.

The server-side #146 fix is intact and correct:
`continuationInfo = softTimedOut && !tailIsAssistantText` (`api/chat.ts`).
When the AI produced a final text reply, the server does **not** emit
`partialContinuation`, so no auto-continue chain churns. This bug is purely
client-side.

## Root cause

The watchdog's #146 suppression (`aiAlreadyResponded`) is a **one-shot
snapshot** taken at the instant the 120s timer fires. It reads
`messagesRef.current` once and decides show-or-suppress right then.

If a final assistant reply lands or is reconciled **at or after** that
instant, nothing re-evaluates — the banner stays on screen next to the
reply. Two ways that happens in the wild:

1. **iOS background→foreground (most likely).** While the PWA is
   backgrounded mid-turn, `setTimeout` is throttled and the SSE fetch may be
   suspended. On resume the `visibilitychange` handler fires
   `refetchHistorySilent()` (which repopulates the full conversation,
   reply included) *and* the throttled 120s watchdog fires late. If the
   watchdog's snapshot is read before the refetch's `setMessages` commits +
   the `messagesRef` sync effect runs, `aiAlreadyResponded` is stale-false →
   banner shows → reply then paints → banner is stuck.
2. **Slow turn finishing just after 120s.** The watchdog snapshot sees no
   reply yet; the reply lands a beat later; nothing dismisses the banner.

Diagnosis against the original hypotheses:

| Hypothesis | Verdict |
|---|---|
| Server still setting `partialContinuation` despite the guard | **No** — server #146 guard is correct and reachable; verified in `api/chat.ts`. |
| Client renders banner from an unconditional `setTimeout` not cleared on arrival | **Partly** — the 120s watchdog *is* cleared when `pending` flips, but its suppression check is a stale one-shot snapshot. |
| State race: banner fired from stale state before the reply was in `messagesRef` | **Yes** — this is the mechanism (snapshot read before reconcile). |
| Mixed mode: banner shows, retry/refetch succeeds, nothing dismisses it | **Yes** — this is why it *stays*. |

So #200 is the predicted next instance of the class `docs/bug-patterns.md`
§(3)A called out: *"success arrival and watchdog timeout are racing in the
same component lifecycle, and neither is the canonical source of truth."*
#146 suppressed at the fire instant; #200 makes the suppression continuous.

## Fix

Turn the one-shot snapshot into a **continuous invariant**: the soft-timeout
banner may never coexist with a finished assistant reply.

- New pure helper `hasVisibleAssistantReply(messages)` in
  `src/lib/chat-helpers.ts` — true when the last *user-visible* message
  (trailing internal `tool` rows skipped) is an assistant message with
  visible content. The optimistic user bubble guarantees this is false until
  a genuine reply for the current turn lands.
- The watchdog string is hoisted to a shared constant
  `TIMEOUT_BANNER_MESSAGE` so the producer and the suppressor can't drift.
- **Auto-dismiss effect** (`Chat.tsx`): on every `messages` change, if
  `error === TIMEOUT_BANNER_MESSAGE` and a reply is present, clear it.
- **Render guard** (`Chat.tsx`): `error && !timeoutBannerSuppressed` so the
  two never co-render for even one frame.

Both are scoped to `TIMEOUT_BANNER_MESSAGE` only — genuine errors
(`modelError`, `persistError`, upload failures) are never auto-cleared. When
the watchdog fires on a turn that genuinely produced **no** reply,
`hasVisibleAssistantReply` stays false and the legitimate warning still
shows. The #146 server narrowing is untouched — this adds to it.

## Regression test

`src/lib/chat-helpers.test.ts` — `hasVisibleAssistantReply` cases plus a
`bannerVisible(error, messages)` gate that mirrors the component:

> *THE REGRESSION:* soft-timeout fired **and** a final assistant reply
> arrived → banner **NOT** visible.

Plus the inverse guards: a genuinely-empty turn still shows the banner, and a
real error banner is never suppressed by a present reply.
