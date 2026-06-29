# Agentic design — turn resilience & limits

Living doc for the chat pipeline's resilience work (`feat/server-side-turn-resilience`).
Goal (Joe): a meal log is **one atomic action** — submit, get a reply. Whatever
happens in between (tool calls, retries, timeouts, partial responses) is
infrastructure and must never surface unless we genuinely give up.

## Phase 1 — single-knob turn limits ✅ (this PR)

All per-turn duration/iteration limits now live in **`api/_lib/turn-limits.ts`**.
Nothing downstream hardcodes `55_000` / `60_000` / `8` / `10` anymore.

| Constant | Value | Derives |
|---|---|---|
| `MAX_TURN_DURATION_MS` | `60_000` | **THE KNOB** (Hobby ceiling) |
| `MAX_TURN_DURATION_S` | `60` | `= floor(MS / 1000)` |
| `SOFT_TIMEOUT_OFFSET_MS` | `5_000` | graceful-exit margin |
| `SOFT_TIMEOUT_MS` | `55_000` | `= MAX_TURN_DURATION_MS − OFFSET` |
| `MAX_TOOL_ROUNDS` | `25` | raised 8→25 for agentic turns |
| `MAX_CONSECUTIVE_ASSISTANTS` | `30` | `= MAX_TOOL_ROUNDS + 5` (runaway guard) |

### Single-knob switch to Pro

Joe is on Vercel **Hobby** (60s) and will upgrade to **Pro** (300s) later. To flip:

1. `turn-limits.ts` → `MAX_TURN_DURATION_MS = 300_000`
2. `api/chat.ts` → `export const config = { maxDuration: 300 }`
3. redeploy. **No other code changes.**

Why two edits, not one: Vercel reads `config.maxDuration` by **static analysis at
build time**, so that value must be a literal — it can't be an imported constant.
`chat.ts` asserts the literal equals `MAX_TURN_DURATION_S` at module load and logs
`[turn-limits] DRIFT: …` if they disagree, so a forgotten edit is caught immediately.
Everything else (soft-timeout, round caps, runaway guard) is fully derived from
the knob and needs no edit.

### The runaway-guard invariant

Raising `MAX_TOOL_ROUNDS` 8→25 was unsafe on its own: a single long turn persists
one assistant row per round, so a 25-round turn writes ~25 consecutive assistant
rows. The runaway guard (`MAX_CONSECUTIVE_ASSISTANTS`, formerly 10) would then
trip on the next auto-continue and abort a healthy turn. Keeping the guard
**above** the round cap (`= MAX_TOOL_ROUNDS + 5`) preserves the protection against
real retry storms without false-tripping. Enforced by a unit test.

### Why turns are limited (Joe's question, answered)

The hard wall is the **Vercel function ceiling** (`maxDuration`, 60s on Hobby).
The soft-watchdog aborts the model stream 5s early to exit gracefully. Within one
60s invocation you realistically reach ~8–12 tool rounds; longer work is stitched
across invocations by the auto-continue chain. Raising the ceiling (Pro = 300s)
is the single-knob switch above. **Auto-continue stitching stays in place** for
genuinely long turns — Phase 2 hardens it rather than removing it.

## Phase 2 — invisible resilience (planned, separate PR)

- **Server-side retry with backoff** (up to 5 attempts) on transient failures
  (rate limit, 5xx, mid-stream break), **budget-aware** so it never retries past
  the soft-timeout. Built carefully around the existing soft-watchdog so it does
  not retry the graceful end-of-budget abort.
- **Silent "still working…" indicator** after ~15s instead of any canned message;
  integrated with the #200/#205 activity-aware watchdog (no banner during active
  streaming).

## Phase 3 — client reconnect/resume (planned, separate PR)

- On client reconnect, fetch server-truth conversation state; if a turn's partial
  work was persisted (tool results via `persistInline`), render it and let the
  auto-continue finish the reply.
- **Vercel constraint, stated honestly:** a stateless function can't keep a live
  stream alive to "resume" after the client disconnects — the function ends when
  its response ends. So true mid-stream resume = persisted-partial + refetch +
  auto-continue, not a re-attached socket. Documented so we don't over-promise.
