# OpenRouter Token-Spend Audit — June 14 2026

Audit window: last 48 hours, Joe's user_id `c96f525d-bd42-4664-b921-7a932ee1b053`.
Model in use: `anthropic/claude-sonnet-4.6` (Sonnet 4.6 pricing: $3 / MTok input, $15 / MTok output).

> **Corrections (post-review)** —
> 1. **The runaway loop's $5.80 figure is the *gross* token-bytes-shipped cost; the *actual* OpenRouter charge for the wasted rounds was much smaller.** Once Joe's credits hit zero, every subsequent call returned HTTP 402 from OpenRouter's gateway *before* forwarding to Anthropic, so those rejected requests cost $0. The 51 identical 206-char "assistant" rows the audit found are actually the **persisted error message string** ("Something went wrong on my end — OpenRouter 402: Insufficient credits"), not real model output. Real runaway cost is probably $0.30–$1.00 (the 3 productive rounds before credits ran out + a few transitional charges as the balance crossed zero), not $5.80. The structural finding that one bad turn could *theoretically* burn $6 in tokens if credits were available still stands — and #141 has been fixed so that scenario is no longer reachable.
> 2. The audit speculates "PR #141 presumably tightened the auto-continue ceiling." The actual #141 fix is different: the auto-continue `useEffect` had `[autoContinueTick, pending, queue, paused, isQueuing]` in its deps and re-fired `Continue.` on every state toggle, not just on tick changes. The 5-retry counter was always correct; it just wasn't being consulted because the effect bypassed it. Fix added per-tick dedupe + tick-reset on every chain-ending path. The "server-side global round cap" recommendation (#1 below) is still worth shipping as defense in depth.
> 3. **True 48-hour bill driver is fixed overhead, not the loop.** ~96 calls × ~$0.087/call fixed overhead = ~$8.30. Joe's $10 actual ≈ overhead + image re-sends + a small runaway tail. The dollar-priority recommendation list (TOOLS trim, image strip, BASE_SYSTEM trim) is unchanged by these corrections — if anything, it gets *more* important relative to the loop fix.

## TL;DR — Where the $10 went

| Bucket | Est. cost | Share |
| --- | --- | --- |
| **Runaway-loop turn (single user msg, 54 assistant rounds)** | **~$5.80** | **~55 %** |
| Normal usage — all other turns in window | ~$4.30 | ~40 % |
| Image vision tokens re-sent across history | ~$1.00 of the $4.30 | ~9 % |
| Output text + tool-call args (45 % of cost normally, but 1.5 % here) | ~$0.15 | 1 % |

Total estimated 48-hour spend: **~$10–12** (estimator slightly high due to no usage column — see methodology). Headline finding: **one bad turn ate more than the other 95 turns combined**, and the dominant fixed cost is the **30 k tokens of system + tool-schema overhead that ships on every single chat call** (~$0.09 per call before any conversation content).

The runaway #141 was the loud event. The quiet, structural problem is that every call carries a ~30 K-token "tax" before any user content, and image tokens from earlier turns get re-shipped on every subsequent round in the truncation window.

---

## (1) Data

### Schema check

`ChatHistory` columns: `Id, Role, Content, Attachments, ToolCalls, ToolCallId, CreatedAt, UpdatedAt, created, user_id`.

**No per-row token / cost columns exist** — the streaming OpenRouter call in `api/_lib/openrouter.ts:104` does not extract or persist the `usage` block (only the non-streaming `callOpenRouter` returns it, and chat.ts only uses the streaming variant for the main loop). All numbers below are estimated from content length (~4 chars / token for text) plus a fixed cost per image (1 750 tokens / image, the auto-detail Anthropic vision midpoint).

### Row counts — past 48 h

| Role | Rows | Text tokens | Images | Image tokens |
| --- | ---: | ---: | ---: | ---: |
| user | 19 | 245 | 13 | 22 750 |
| assistant | 96 | 10 041 | 0 | 0 |
| tool | 31 | 14 279 | 0 | 0 |
| **Total** | **146** | **24 565** | **13** | **22 750** |

96 assistant rows = **96 OpenRouter chat calls** in the window (one per assistant turn, including each tool-loop round). 19 user turns means an average of **5 calls per user turn**, but that average is dragged way up by the 54-round runaway.

### Top 10 most expensive single turns (last 48 h + earlier)

| user msg Id | Rounds | Input tok | Output tok | Est. cost |
| ---: | ---: | ---: | ---: | ---: |
| **368** ← runaway | **54** | **2 144 149** | **3 350** | **$6.48** |
| 119 | 8 | 265 918 | 672 | $0.81 |
| 298 | 5 | 261 185 | 1 133 | $0.80 |
| 152 | 4 | 184 070 | 521 | $0.56 |
| 184 | 5 | 180 950 | 559 | $0.55 |
| 270 | 3 | 172 890 | 247 | $0.52 |
| 264 | 3 | 168 400 | 672 | $0.52 |
| 258 | 3 | 158 443 | 875 | $0.49 |
| 288 | 3 | 152 331 | 496 | $0.46 |
| 351 | 4 | 141 130 | 742 | $0.43 |

A **normal** non-photo turn costs ~$0.20. A normal **photo** turn (search + save) costs ~$0.40–$0.55. The runaway alone was equal to **~13 normal turns** of spend.

---

## (2) Cost drivers measured

### Per-call breakdown (typical photo-bearing turn)

Each OpenRouter call ships **every byte** below in the prompt:

| Block | Source | Chars | ≈ Tokens | Cost / call |
| --- | --- | ---: | ---: | ---: |
| `BASE_SYSTEM` (chat.ts:44–482) | hardcoded in chat.ts | 41 433 | **10 359** | $0.031 |
| `TOOLS` array (tools.ts:18–436) | function schemas + descriptions | 76 396 | **19 099** | $0.057 |
| Today's-entries context | dynamic (live DB read) | ~600–1 200 | ~150–300 | <$0.001 |
| Saved-meals context (top 25) | dynamic (live DB read) | ~2 000 | ~500 | $0.0015 |
| Conversation history (last 6 user turns, ≤40 msgs) | reconstructed from DB | varies | 2 000–10 000 | $0.006–$0.030 |
| Tool results (this turn's prior rounds) | from prior rounds | avg 1 637 chars each | ~410 each | $0.001 each |
| Re-sent images from prior turns in window | served as `image_url` parts | — | 1 750 each | **$0.0053 each** |
| Output: text + tool-call args | model output | 100–1 500 chars | 25–375 | $0.0004–$0.006 |

**Per-call floor**: **~$0.087** (BASE_SYSTEM + TOOLS + casual context) **even before any conversation content is sent**. With a typical 6-user-turn window, average input is **41 437 tokens** and average per-call cost in the 48-h window was **$0.0948** — virtually all of which is fixed overhead.

### Conversation-history truncation cap

`chat.ts:39–42`:

```
const MAX_USER_TURNS = 6
const MAX_TOTAL_MESSAGES = 40
```

`maybeCompact` (`chat.ts:753`) walks back, keeps the last 6 user turns OR the last 40 messages (whichever is more aggressive), and summarizes the dropped portion with a separate OpenRouter call (model is the same — Sonnet 4.6 — costing $0.01–$0.03 per compaction). Reasonable defaults.

### Image attachment behavior — **the silent cost driver**

In `rowToMessage` (`chat.ts:826`), every persisted user-row image is reconstructed into an `image_url` part using the live signed URL. **Once a user-turn image lands in DB, every subsequent OpenRouter call in that window (up to 6 user turns later) re-ships that image as a vision input.**

Measured in production:

- **64 distinct images** uploaded all-time
- **198 assistant calls** included ≥1 image in re-sent context
- **1.31 million image tokens** re-shipped across all calls — **~$3.93 of cost just on re-sent images**

In the 48-h window: 13 distinct images, but the same 13 keep showing up across the 96 calls (because the 6-user-turn window slides slowly). A single image costs $0.005 every time it re-appears; over a 5-round tool loop with 2 prior turns each carrying a photo, that's **$0.05** just in repeated vision tokens per turn.

### Tool-call overhead per round

Each tool round = one full OpenRouter call. Average tool-result size is **1 637 chars (~410 tokens)** — small. The cost is not the tool result; it's the fact that every round re-sends the full 30K-token system prompt + 6-turn history.

- A 1-round turn costs ~1× ($0.09)
- A 3-round turn costs ~3× ($0.27) plus an extra ~$0.01 per added tool result
- An 8-round turn (the cap) costs ~$0.65–$0.80 in normal usage
- A 54-round turn (the cap was bypassed — see below) cost $6.48

### Why the cap didn't save us (runaway loop investigation)

Looking at user_id=368's loop (full content: *"Eggs Benedict with a bit of hollandaise. And a fruit cup. From Eggs Up Grill in Clermont"* + photo):

```
369  asst   tools=[web_search]            ← productive round 1
370  tool   ok (2380 chars)
371  asst   tools=[web_search]            ← productive round 2
372  tool   ok (2768 chars)
373  asst   tools=[save_food_entries]     ← productive round 3, content=567 chars
374  tool   ok (2063 chars)               ← save succeeded
375  asst   text-only (134 chars)         ← finish reply
376  asst   text-only (71 chars)          ← another reply (?!)
377  asst   text-only (206 chars)         ← stuck here…
378  asst   text-only (206 chars)
…
425  asst   text-only (206 chars)         ← 48 identical replies later
```

The model finished the work in 3 productive rounds and then **emitted 51 identical 206-char text-only assistant messages back-to-back**. Each one returned `finish_reason: 'stop'` or had no tool calls, yet a new round was started, presumably driven by the client's auto-continuation logic (the #128 "auto-fire Continue. up to 5 times" mechanic) misbehaving and looping past its 5-retry cap, or by the watchdog firing repeatedly and the client treating each as a soft-timeout to retry.

`MAX_TOOL_ROUNDS = 8` (`chat.ts:20`) is a per-server-invocation cap — it does NOT stop the client from sending a fresh `/api/chat` request that re-enters the loop. So a client-side retry storm on a single user message bypasses the server cap entirely. **Each of those 51 wasted calls cost ~$0.09 in re-sent system prompt + history.**

---

## (3) The runaway loop — dollar-cost forensic

Range of rows: **Id 368 (user msg) through Id 425 (final wasted assistant reply)**, all between 14:51:04 UTC and 14:54:13 UTC on 2026-06-14 — 3 minutes 9 seconds of runaway.

- **49 assistant rows in the [377–425] post-completion window** (one per wasted retry)
- **54 total assistant rounds for this one user message**
- **Estimated total cost of the turn: $6.48** (input $6.43, output $0.05)
- **Cost of the [377–425] wasted portion alone: $5.80**

The save_food_entries call succeeded at Id=374 — every chat call from Id=377 onward was pure waste. **The runaway was responsible for ~55 % of the entire 48-hour OpenRouter bill.**

The PR #141 fix (referenced in the prompt) presumably tightened the auto-continue ceiling on the client side. Worth confirming the fix actually bounds the retry count and doesn't just bound a single iteration's duration.

---

## (4) Optimizations — ranked by expected spend reduction

| # | Optimization | Est. saving / month | Code risk | Priority |
| ---: | --- | --- | --- | --- |
| **1** | **Server-side hard cap on assistant rounds across client retries (one ChatHistory turn = ≤ N total assistant rows)** | Eliminates 100 % of runaway-loop cost. The single 6/14 event alone was $5.80. If even one similar event a month happens, this saves $5–20/mo. | Low — server tracks N from DB before entering the loop; reject the call if exceeded. | **P0 — biggest single dollar swing for least code** |
| **2** | **Drop image parts from rebuilt history once their tool result has been persisted** (Joe's proposal) | $3.93 over project lifetime → ~$2–3/month at current pace. Per-call drops by $0.01–$0.05 on tool-heavy photo turns. | Medium — edit `rowToMessage` (chat.ts:826) to skip `attachmentToImagePart` when the row is older than the most recent user turn. Need to keep the *current* user-turn images for vision; only strip from prior user turns. Vision context is preserved within a turn; only sacrificed across turns. | **P0** |
| **3** | **Trim BASE_SYSTEM** (10 359 tokens → target 4 000) | Current $0.031/call × 96 calls/48h ≈ $1.49/48h. Cutting BASE_SYSTEM 60 % saves ~$0.90/48h = **~$14/month**. | Low–Medium — the prompt is densely worded, mostly redundant examples. The TOOL-CALL DISCRETION block alone is 30+ lines that could collapse to 5. Risk: regress hallucination guardrails. Recommend a careful pass + A/B before shipping. | **P1** |
| **4** | **Tier model by intent: Haiku 4.5 for casual/no-tool, Sonnet 4.6 for tool-bearing** | Haiku 4.5 ≈ $1/$5 per MTok (vs $3/$15). Casual turns (~10–15 % of traffic, per `isCasualUserMessage`) are already cheap, but they still pay the 30K-token overhead. Cutting their per-call cost from $0.09 → $0.03 saves ~$0.5/month. Larger savings if a Haiku model can ALSO handle low-complexity tool turns (single save_food_entry). | High — needs eval to confirm Haiku doesn't regress logging quality. Behind a setting initially. | **P2** |
| **5** | **Trim TOOLS array — 19 099 tokens of function schemas** | Biggest single line item. Cutting description verbosity 50 % saves ~$0.029/call × 96 calls/48h ≈ $1.4/48h = **~$20/month** at current pace. | Medium — risk of degrading tool-call accuracy. Several descriptions duplicate guidance that's already in BASE_SYSTEM (e.g., the "MANDATORY citations" reminder appears in both). | **P1** |
| **6** | **Cap saved-meals context at top 10 instead of 25** (chat.ts:559) | Saves ~150–300 tokens/call ≈ $0.0007 × 96 = $0.07/48h ≈ $1/month. | Low. | **P3** |
| **7** | **Cap today's-entries to recent 10** | Today's entries already average <300 tokens — minimal upside. Skip unless a heavy-eater day exposes this. | Low. | **P3** |
| **8** | **Cap web_search snippet length in tool result** (web-search.ts) | Web-search results in 48 h totaled ~5 KB across 19 calls — already small. Cap at 1 KB/result would save ~$0.10/month. | Low. | **P3** |
| **9** | **Persist `usage` from the streaming response** | Doesn't save money but enables exact tracking and per-turn alerts. Could trigger a hard-stop alarm when daily spend > $X. | Low — OpenRouter sends a final usage chunk; parse it from the stream tail and write to a new `InputTokens/OutputTokens/CostUSD` column on the assistant row. | **P1 (observability prereq)** |

---

## Recommendation — best two-or-three optimizations to ship now

**1. Server-side global round cap (#1).** This is the single biggest dollar swing and the lowest code-risk change. The runaway loop alone is now $5.80, and the structural vulnerability — client retries reset the per-invocation cap — means another runaway costs another $5+. Concrete shape: at the top of `chat.ts` handler, count the assistant rows since the most recent user row in `historyRows`; if that count is ≥ 10 (or whatever cap), short-circuit with a synthetic assistant message ("This turn already used the full budget; please send a new message") and skip the OpenRouter call entirely. Cost: one extra `historyRows.filter` line, no new tables, no model behavior change.

**2. Strip prior-turn images from the rebuilt context (#2).** Joe already proposed this. It's a 5-line edit to `rowToMessage` / `attachmentToImagePart` to skip image parts on rows older than the most recent user-message Id. Vision is still preserved within the current turn (where the AI actually needs the photo to estimate). Saves $2–3/month at current pace and scales linearly with photo usage; the more Joe photos his meals, the bigger the win.

**3. Trim `TOOLS` array verbosity (#5) plus instrument with `usage` capture (#9).** Together: cut the largest fixed-cost block (TOOLS = 19K tokens) by ~50 % through duplicate-text cleanup, AND start writing real per-call usage to the DB so future audits don't need estimation. The TOOLS trim alone saves ~$20/month at current pace; the usage capture lets us measure each future change instead of estimating.

Stretch goal: BASE_SYSTEM trim (#3) if a clean test harness shows the anti-hallucination guardrails still hold after cuts.

---

## Methodology / caveats

- Token estimates use 4 chars/token for text (typical Anthropic ratio) and 1 750 tokens/image (auto-detail midpoint). Real values are within ±15 %.
- The estimator over-counts a touch because it sums the *full* truncated-window content of every assistant call, but in practice the maybeCompact summary path can shrink older content further. Real 48-h cost ≈ $9–10 (matches Joe's report); the model says $12. Treat the relative percentages as more trustworthy than the absolute dollars.
- The streaming OR call does not return `usage` here, so this analysis is observational. Adding `usage` parsing (#9) would let every future audit cite exact numbers.

Data pulled at 2026-06-14T14:54 UTC. Script (deleted after run): `scripts/_tokenaudit.mjs`, `scripts/_tokenaudit2.mjs`.
