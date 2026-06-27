# Tiered model routing (perf/model-routing-tiered)

Autonomous, server-side selection of a Claude tier per chat turn — a "smart
blend of affordable models … wiser models for image analysis / agentic
actions" (Joe's words; he approved autonomous routing with **no** user-facing
picker or disclaimer). All three tiers are Claude via OpenRouter.

## Tiers (IDs + pricing verified against the live OpenRouter catalog)

| Tier | Model | OpenRouter ID | $/M in | $/M out | Used when |
|---|---|---|---:|---:|---|
| 1 | Haiku 4.5 | `anthropic/claude-haiku-4.5` | 1 | 5 | **Default** — plain-text turns |
| 2 | Sonnet 4.6 | `anthropic/claude-sonnet-4.6` | 3 | 15 | Any image on the current message (vision) |
| 3 | Opus 4.8 | `anthropic/claude-opus-4.8` | 5 | 25 | Heavy context (> 50K estimated input tokens) |

**Two corrections to the original brief:**
- **Opus is $5/$25, not "$15/$75."** That figure was old Opus-3 pricing; Opus
  4.6/4.7/4.8 are all $5/$25 on OpenRouter (verified). The cost projection below
  uses the real numbers.
- **Opus 4.8 is the latest** ($5/$25, same as 4.6/4.7) and is what OpenRouter
  serves, so per "pick the latest available" we route Tier 3 to **4.8**, not 4.6/4.7.
  (`-fast` variants exist at higher prices and are deliberately not used.)

## Routing logic — `api/_lib/model-router.ts` (`selectModelTier`)

First-pass heuristic, evaluated in order:

1. **Dev override** (`?model_tier=haiku|sonnet|opus`) — honored **only** when the
   `ALLOW_MODEL_TIER_OVERRIDE=1` env flag is set, so external production requests
   can't force a tier. Unset in prod ⇒ ignored.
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

**Deliberately the simple version.** Mid-turn escalation (Haiku → Sonnet/Opus
when a tool chain runs deep) and a Haiku pre-classifier are future polish, not here.

## Prompt caching trade-off (preserved on every tier)

`cache_control: { type: 'ephemeral', ttl: '1h' }` stays on the static system
block for **all** tiers. **Caches are per-model**, so a turn that routes to a
different tier than the previous turn pays a cold cache-write on that tier's
first use, then reads warm within the 1h window. Net: caching still wins
within each tier's own traffic; the cross-tier cold-writes are the cost of the
blend and are bounded (the static prefix is ~the trimmed BASE_SYSTEM). Haiku
being the dominant tier means most turns hit a warm Haiku cache. The prompt
itself is **unchanged** — the `perf/token-cost` merge already trimmed it; the
wins here are model-rate differences, not further prompt cuts.

## Observability

- `model_used` + `model_tier` on the `final` SSE event (response metadata). Not
  user-facing; the client logs it, shows it in the dev HUD, and attaches the
  routed model to the auto-bug diagnostic on errors (`[model=…] …`).
- Per-round and per-turn cost logs in the function logs:
  `[chat] router → tier=… model=… estInputTok=…` and
  `[chat] turn cost ~$… (tier=… input=… output=…)` — the before/after A/B counter.
- **Dev HUD:** open the chat with `?debug=1` to see `routed: <tier> · <model>`
  for the latest turn. Hidden in normal use.

## Cost projection (back-of-envelope)

Assume a representative turn ≈ **12K input + 800 output tokens** (system prompt
dominates input; replies are short). Per-turn cost by tier:

| Tier | 12K in + 800 out |
|---|---:|
| Haiku | $0.012 + $0.004 = **$0.016** |
| Sonnet | $0.036 + $0.012 = **$0.048** |
| Opus | $0.060 + $0.020 = **$0.080** |

**Pre-routing** (everything on Sonnet, the old default): **$0.048 / turn**.

**Post-routing** at an assumed mix of **70% Haiku, 25% Sonnet, 5% Opus**:
```
0.70 × 0.016 + 0.25 × 0.048 + 0.05 × 0.080
= 0.0112 + 0.0120 + 0.0040
= $0.0272 / turn  (weighted average)
```

**≈ 43% reduction** vs all-Sonnet at this mix. The savings scale with the Haiku
share: at 80/15/5 it's ~$0.024/turn (**~50%**); a heavier image mix pushes it
back toward Sonnet. Note Opus is only 1.7× a Sonnet turn here (not 5×, because
its real rate is $5/$25), so the Tier-3 escalations are cheap insurance, not a
cost blow-up. **Expected steady-state: 40–55% lower chat token cost.**

Caveat: this is a model, not a measurement — the real mix and per-turn token
counts come from the cost logs above. Measure after a week of real usage
(filter function logs for `[chat] turn cost`) and compare against the
pre-routing all-Sonnet baseline.

## Verification

- Unit tests: `api/_lib/model-router.test.ts` (image → Sonnet, big-context →
  Opus, default → Haiku, override precedence, the verified IDs/pricing, and the
  `estimateTurnCostUsd` math against `response.usage`).
- Production smoke tests (post-deploy): `hi` → Haiku; image attached → Sonnet;
  a >50K-token context → Opus — asserting `model_used` on the `final` event.
