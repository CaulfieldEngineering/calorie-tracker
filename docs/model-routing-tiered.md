# Tiered model routing — provider-mixed (perf/model-routing-provider-mix)

Autonomous, server-side selection of a model per chat turn — a "smart blend of
affordable models … wiser models for image analysis / agentic actions … doesn't
even have to be Anthropic only" (Joe's words; he approved autonomous routing
with **no** user-facing picker). Models are chosen by **cost/quality fit across
providers**, all via OpenRouter.

## The single editable config

`TIER_MODELS` in `api/_lib/model-router.ts` is the **one knob** — tier →
OpenRouter model ID. Joe edits these via chat and ships a new build; no env vars,
no user settings. It doubles as the rollback lever (revert a line, redeploy).

```ts
export const TIER_MODELS = {
  tier1_chat:    'anthropic/claude-haiku-4.5',   // #206: reverted from gemini-2.5-flash
  tier2_vision:  'anthropic/claude-sonnet-4.6',
  tier3_agentic: 'anthropic/claude-opus-4.7',
} as const
```

> **#206 — Tier 1 reverted to Haiku.** Gemini 2.5 Flash intermittently
> returned an **empty response on the round after a tool call** (e.g.
> web_search), which the loop read as "done" → the "turn didn't finish
> cleanly" fallback → an infinite recovery loop. The single-round pre-ship
> smoke test missed it (the failure is multi-round + intermittent). Haiku
> is proven-reliable on Joe's multi-round tool turns and still ~3× cheaper
> than the old Sonnet default. Gemini stays in `MODEL_PRICES` for
> re-introduction once multi-round web_search reliability is validated.
> Separately, the loop is now hardened (retry an empty post-tool round
> once; never persist an empty poison-pill message) so **any** model's
> empty-round flakiness is non-fatal.

## Tiers (current)

| Tier | Model | OpenRouter ID | $/M in | $/M out | When |
|---|---|---|---:|---:|---|
| `tier1_chat` | Claude Haiku 4.5 | `anthropic/claude-haiku-4.5` | 1 | 5 | **Default** — text turns |
| `tier2_vision` | Claude Sonnet 4.6 | `anthropic/claude-sonnet-4.6` | 3 | 15 | Image on the current message |
| `tier3_agentic` | Claude Opus 4.7 | `anthropic/claude-opus-4.7` | 5 | 25 | Heavy context (>50K est. input tokens) |

**Rationale:**
- **Tier 1 → Gemini 2.5 Flash.** ~3–4× cheaper than Haiku ($1/$5) and very fast;
  strong enough for "log a banana / what's my protein / today's totals." Verified
  it works through the *existing* pipeline unchanged: HTTP 200, OpenAI-format
  tool calls fire correctly, streaming + usage return, and the Anthropic
  `cache_control` block is **gracefully ignored** (no error). Trade-off: Gemini
  gets **no** prompt-cache discount on that block (cross-provider caching is a
  later item), but its base rate already beats *cached* Haiku for most turns.
  Fall back to `anthropic/claude-haiku-4.5` only if Flash measurably
  underperforms on real CT conversations (test before declaring).
- **Tier 2 → Sonnet 4.6.** Known-strong on portion estimation; the prompt is
  tuned for it. A/B vs `google/gemini-2.5-pro` ($1.25/$10) is a later experiment.
- **Tier 3 → Opus 4.7** (Joe's explicit v1 pick). Opus **4.8** is available at the
  **same** $5/$25 if he wants the newer model — one-line swap in `TIER_MODELS`.
  `google/gemini-2.5-pro` is the cheaper budget A/B alternative.

**ID note:** OpenRouter uses dotted versions (`claude-sonnet-4.6`), not the
Anthropic-direct hyphenated form (`claude-sonnet-4-6`) the brief used. The IDs
above are the verified OpenRouter forms. Opus pricing is $5/$25 (not the
brief's "$15/$75" — that was Opus-3 pricing).

## Routing logic — `selectModelTier`

First-pass heuristic, evaluated in order:

1. **Dev override** (`?model_tier=tier1_chat|tier2_vision|tier3_agentic`) — honored
   **only** when the `ALLOW_MODEL_TIER_OVERRIDE=1` env flag is set, so external
   production requests can't force a tier. Unset in prod ⇒ ignored.
2. **`imageCount > 0` → Sonnet.** Vision quality for food recognition / portions.
   Image beats heavy-context: a huge multimodal turn still routes to Sonnet.
3. **`estimatedInputTokens > 50K` → Opus.** Long history / multi-step reasoning.
4. **else → Haiku.**

The decision runs in `api/chat.ts` **after** the on-wire `conversation` is
assembled (system prompt + compacted history + current turn), so the
context-size estimate reflects what's actually sent — not the raw, pre-compaction
history. `body.model` from the client is now **ignored** (the Settings model
dropdowns are inert; removing that UI is a separate cleanup, out of scope here).

Token estimate is a cheap `chars / 3.5` (`estimateTokensFromChars`) — good enough
for a threshold, no extra round-trip to a token-count endpoint. Real per-turn
token counts come back from OpenRouter's usage chunk and drive the cost log.

**Deliberately the simple version.** A per-turn intent pre-classifier (a tiny
Tier-1 call) and mid-turn escalation are a **later PR** (see the agentic-design
program) — this is just the cheap shape.

## The `function` dimension (cost-tracker prerequisite)

Independent of which tier ran the turn, `classifyFunction` labels **what the
turn did** — `photo_analysis` (image attached) / `agentic` (a tool fired) /
`chat` (plain). It rides on the `final` event as `chatFunction` and is what the
upcoming cost tracker stores per row so spend can be broken down per *function*
as well as per *model*.

## Prompt caching trade-off (per provider)

`cache_control: { type: 'ephemeral', ttl: '1h' }` stays on the static system
block. **Anthropic** models (Tiers 2/3) honor it — warm reads within the hour.
**Gemini** (Tier 1) ignores it without error (verified) and gets no discount —
Gemini's own context-caching is a *different* API (longer-lived, billed per
token-hour) and is a documented **future** cross-provider-caching item. Even
uncached, Gemini Flash's $0.30/$2.50 beats *cached* Haiku for most turns, so the
blend still wins. The cache key must not include per-user data in the cached
prefix (the static BASE_SYSTEM block is user-agnostic — good).

## Observability

- `model_used` + `model_tier` + `chatFunction` on the `final` SSE event (not
  user-facing): drives the dev HUD, the upcoming cost tracker, and the auto-bug
  diagnostic (`[model=…] …`).
- Per-round + per-turn cost logs (the before/after A/B counter):
  `[chat] router → tier=… model=… estInputTok=…` and
  `[chat] turn cost ~$… (tier=… model=… fn=… input=… output=…)`.
- **Dev HUD:** open the chat with `?debug=1` → `routed: <tier> · <model>`.

## Cost projection (back-of-envelope)

Representative turn ≈ **12K input + 800 output tokens**. Per-turn cost by tier
model:

| Tier model | 12K in + 800 out |
|---|---:|
| Gemini 2.5 Flash (tier1) | $0.0036 + $0.0020 = **$0.0056** |
| Sonnet 4.6 (tier2) | $0.036 + $0.012 = **$0.048** |
| Opus 4.7 (tier3) | $0.060 + $0.020 = **$0.080** |

**Pre-routing** (everything on Sonnet, the old default): **$0.048 / turn**.

**Post-routing** at an assumed mix of **70% tier1 / 25% tier2 / 5% tier3**:
```
0.70 × 0.0056 + 0.25 × 0.048 + 0.05 × 0.080
= 0.0039 + 0.0120 + 0.0040
= $0.0199 / turn  (weighted average)
```

**≈ 59% reduction** vs all-Sonnet at this mix — a step up from the ~43% of the
Claude-only blend, because Tier 1 (the dominant share) is now ~8× cheaper than
Sonnet instead of 3×. At 80/15/5 it's ~$0.0157/turn (**~67%**). A heavier image
mix pushes it back toward Sonnet. With the agentic-design work (tool reduction,
window summarization) layered on, Joe's **70–85%** target is reachable.

Caveat: a model, not a measurement — real mix + token counts come from the
`[chat] turn cost` logs (and soon the cost tracker). Measure after a week vs the
all-Sonnet baseline.

## Verification

- Unit tests: `api/_lib/model-router.test.ts` (image → `tier2_vision`,
  heavy-context → `tier3_agentic`, default → `tier1_chat`, override precedence,
  the verified IDs/pricing, model-keyed `estimateTurnCostUsd`, `classifyFunction`).
- Production smoke tests (post-deploy): `hi` → tier1 Gemini Flash; image → tier2
  Sonnet; >50K context → tier3 Opus — asserting `model_used`/`modelTier`/
  `chatFunction` on the `final` event.
