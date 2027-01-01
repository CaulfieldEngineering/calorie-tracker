# Bug #203 — multimodal turn fails with a dead-end "unexpected response"

**Status:** mitigated + instrumented (branch `fix/multimodal-chat-error-203`)
**Class:** chat error-surfacing — a real failure masked into a generic,
unactionable banner. Distinct root cause from #200 (which was a *false*
banner over a *successful* reply); they share only the banner system.
**Tracking:** auto-filed as DevNote **#203** (the "reported automatically ·
bug #203" line in the screenshot is that row).

## Symptom

Joe sent a multimodal message — text + **three food photos**: *"Big lunch.
Jersey Mikes Chipotle Chicken bowl (extra meat), and a turkey sandwich"* —
and got:

> chat: the AI service returned an unexpected response.
> *reported automatically · bug #203*

**No assistant reply was visible.** So unlike #200 this is a genuine failed
request. The banner is generic, so the client caught something and gave up
without telling the user (or triage) what.

## Where the message comes from — exactly

`chat: ` prefix ⇒ the client (`postChatStream` in `src/lib/api.ts`) threw
`chat: ${streamError}`, i.e. the server emitted an SSE `event: error` with
`message: "the AI service returned an unexpected response."`.

That string is produced by exactly one place: `friendlyifyModelError`
(`api/chat.ts`). It deliberately **masks** JS-shaped throws —
`is not defined`, `cannot read properties of undefined`, `is not a function`,
`unexpected token`, `invalid json`, `undefined is not` — down to the generic
line so we never leak internals to the user (#116). The only emitter of the
`error` event is the handler's outer `catch` (`emit('error', …)` when no
`final` was sent yet).

So #203 = a **JS-shaped exception thrown somewhere in the multimodal request
path, outside the inner stream try/catch, masked to the generic line, with
the real cause only `console.warn`'d** server-side (invisible to Joe; the
auto-filed DevNote held only the sanitized text).

## Hypotheses, checked

| # | Hypothesis | Verdict |
|---|---|---|
| 1 | Image payload exceeds a body-size limit | **Unlikely.** Images are pre-uploaded via `/api/upload-images` (#67); the chat body carries hosted URLs, not bytes. No 413 path. |
| 2 | Model can't handle >1 image | **Possible but unconfirmed.** A real provider error (`OpenRouter 4xx: …`) would NOT match the JS-mask patterns, so it would surface verbatim — not as "unexpected response". So #203 is a *JS throw*, not a clean provider error. |
| 3 | **Response/handling too strict → masked JS throw, real error hidden** | **Confirmed mechanism.** This is the bug to fix: the diagnostic is thrown away and the user is left with a dead end. |
| 4 | Timeout mid-stream | **No.** Timeouts/aborts have their own banner ("That turn took too long…"), not "unexpected response". |
| 5 | Client images too large | **Already handled.** `src/lib/images.ts` resizes to 1024px longest edge / JPEG 0.8 and caps at 4 images. Three iPhone photos land at ~150–250 KB each. No change needed. |

**Honest limit:** the exact throwing line could not be pinned by static
reading — every multimodal-touching path I traced (`rowToMessage`,
`persistMessage`, `extractUserMessageContext`, the stream loop) guards its
`JSON.parse`/property access. There is no integration-test harness for
`chat.ts` (the bug-pattern audit flagged this), and I don't have Joe's Vercel
function log for the #203 timestamp. So the fix is built to (a) make the next
occurrence fully diagnosable and (b) give the user a way forward — rather than
guess a specific throw and "fix" the wrong line.

## Fix

Server (`api/chat.ts`) — new `describeModelFailure(rawMessage, { imageCount })`:
- Keeps the user message clean, but when a **masked** generic failure happens
  on a turn that carried **>1 image**, swaps in an actionable hint:
  *"I couldn't process those N photos together. Try sending one photo at a
  time."* (a genuine, non-masked provider error still surfaces verbatim).
- **Always** returns the raw error as a non-user-facing `diagnostic`.

Wired into both failure surfaces:
- the outer `catch` → `emit('error', { message, diagnostic })`
- the `final` event's `modelError` → adds `modelErrorDiagnostic`

Client:
- `postChatStream` (`src/lib/api.ts`) reads the `diagnostic` off the `error`
  event and attaches it to the thrown `Error`; `modelErrorDiagnostic` rides on
  the `ChatResponse`.
- `Chat.tsx` forwards either into the auto-bug report's `detail` (sanitized by
  `errorReporter`: URLs/data-URLs redacted, truncated). The banner text is
  unchanged — diagnostic is triage-only.

Net effect: the **next** "unexpected response" lands in DevNotes with the real
JS error attached, so the specific throw can be pinned and fixed; and the
multimodal user isn't stranded — they're told to send one photo at a time.

## Regression test

`api/chat.test.ts` — `describeModelFailure`:
- masked JS error + 3 images → the actionable "one photo at a time" message,
  diagnostic preserved;
- masked + single image / text-only → generic message;
- a real (non-masked) provider error → shown verbatim even with 3 images;
- diagnostic always carried.

`friendlyifyModelError`'s existing masking behavior is unchanged.

## Recommended follow-up (not in this branch)

Build the recorded-fixture integration test for the chat handler (bug-pattern
audit §(4) item 2): drive a `text + 3 images` request through `handler` with a
mocked OpenRouter stream + mocked DB and assert it succeeds end-to-end. That is
the only way to get a true "multimodal succeeds" regression and to reproduce
the original throw deterministically. Until then, the `diagnostic` passthrough
is what turns the next production occurrence into a debuggable one.
