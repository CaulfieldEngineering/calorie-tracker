# Industry comparison + path to production-grade AI agent (devnote #108)

**Mandate:** compare our AI agent to Claude.ai / Cursor / Copilot
and identify what would take us to parity in user experience and
reliability. No code shipped this turn — alignment first.

## Framing

This is a **single-user app** (Joe). "Industry standard" for
Claude.ai or Cursor assumes millions of users, dedicated chat
infra, on-call teams, telemetry pipelines. Some of those patterns
are wildly over-engineered for one user.

What matters here is **user-experience parity** with those tools,
not infrastructure-scale parity. Where the two diverge below, I'll
say so explicitly.

---

## Dimension-by-dimension gap analysis

### 1. Response quality + latency

| | Industry (Claude.ai) | Us today | Severity |
|---|---|---|---|
| Time-to-first-token | <500 ms typical | ~2-4 s (chat-handler does NocoDB reads BEFORE calling AI) | **8/10** |
| Streaming content | token-by-token render | **none** — phase events only (#103), content arrives as one blob | **9/10** |
| Markdown render | smooth as tokens stream | post-load via React.lazy chunk; fine once content arrives | 2/10 |

**Why this hurts.** Joe sees "Thinking…" → "Reading your diary…" →
nothing for 20 s → entire response appears at once. Claude.ai
shows the AI's reasoning ticking onto the screen in real time,
which feels alive. We have the SSE plumbing already (#103); we
just don't emit content tokens. Fixing this is the single highest
perceived-quality lever we have.

### 2. Tool use reliability

| | Industry | Us today | Severity |
|---|---|---|---|
| Tool selection | model-native function calling, deterministic | OpenRouter tool calling, mostly works | 3/10 |
| Tool errors | structured, AI handles per policy | structured (#102), AI follows policy (#104/#105) | 3/10 |
| Tool latency | <1 s per tool | **5-30 s** when NocoDB throttles, 10 s timeout cap (#104) | **8/10** |
| Rate limit handling | invisible at user layer | **visible throttle errors weekly** (#107: 5 req/s cap) | **9/10** |
| Tool retries | 1, then bail | up to 8 attempts (`MAX_ATTEMPTS=8`), often amplifies throttle | **7/10** |

**Why this hurts.** Industry-standard agents don't expose
rate-limit errors to users. They have backend infra sized for
their workload. We're hitting a 5-rps cap with our normal
operating pattern. Until that's resolved, no amount of prompt
work will hide it.

### 3. Context management

| | Industry | Us today | Severity |
|---|---|---|---|
| Truncation | smart, semantic-aware | last 6 user turns + summary (#88) | 3/10 |
| Long-term memory | separate fact layer, vector store | NocoDB IS the fact layer (food entries) | 1/10 |
| Preference learning | infers + remembers user prefs | none | 3/10 |
| Context window | optimized to model limits | 100 chathistory rows fetched + summarised | 2/10 |

**Why this is OK-ish.** For a calorie tracker, the FoodEntries
table IS the long-term memory. We don't need a vector store. The
truncation is reasonable. The one real gap is **preference
learning** — e.g., Joe usually eats salads at the corner Chipotle,
he doesn't include rice. The AI could remember that. Low priority
unless Joe wants it.

### 4. Conversational continuity

| | Industry | Us today | Severity |
|---|---|---|---|
| Reference past turns | natural, context-grounded | works, occasional over-reach (#84/#88) | 4/10 |
| Re-litigation | rare, AI accepts past decisions | guardrail-fixed (#88) | 3/10 |
| Self-correction | can revise prior claims gracefully | OK | 3/10 |

**Why this is mostly fine.** The #84/#85/#88 saga fixed the
biggest continuity bug (re-logging yesterday's items). What
remains is prompt-quality tuning, not architectural work.

### 5. Reliability under failure

| | Industry | Us today | Severity |
|---|---|---|---|
| Invisible retries | yes | partial — 8 attempts on backend, but storms surface visibly | **8/10** |
| Graceful degradation | yes | yes for chat (#103), yes for Diary (#106) | 4/10 |
| Error language | clear + actionable | clear-ish (#104 friendly translations), still leaks "ThrottlerException" | 5/10 |
| Auto-recovery | yes | yes once throttle cools; not while it's hot | 6/10 |
| Multi-day outages | shouldn't happen | **happens** when NocoDB is in punishment-tier throttle | **9/10** |

**Why this hurts.** Joe has lost days of usability to this. The
multi-day NocoDB hang isn't an outage on their side — it's our
client behavior keeping their throttler armed. #107 audit lays
out exactly why.

### 6. UI/UX polish

| | Industry | Us today | Severity |
|---|---|---|---|
| Regenerate response | yes | **no** | **6/10** |
| Edit-and-resend | yes | **no** | **6/10** |
| Search history | yes | **no** | 4/10 |
| Copy/quote | yes | basic browser copy | 2/10 |
| Smooth markdown | yes | yes (#92) | 1/10 |
| Code-block render | yes with copy button | basic | 2/10 |
| Image lightbox | yes | yes (#36, #37) | 1/10 |

**Why this matters.** Regenerate and edit-and-resend are
Claude.ai's most-used affordances. We don't have either. Adding
both is straightforward (no backend change — just resubmit the
prior user message after a chat-state slice).

### 7. Safety + reliability invariants

| | Industry | Us today | Severity |
|---|---|---|---|
| Never lose user input | yes | mostly — persist-first design (#88) | 3/10 |
| Multi-step atomicity | transaction-style | **NO** — partial failures possible (bulk save/update can land 3 of 5 rows) | 6/10 |
| Duplicate suppression | server-side validation | yes (#88 guardrail) | 2/10 |
| Incomplete state hiding | yes | partial — "loop fallback" message (#100) handles AI mid-tool death | 4/10 |

**Why this is OK for a calorie tracker.** Atomicity matters less
here than for, say, financial software. A partial bulk save
("logged 3 of 5") is recoverable by the user.

### 8. Multi-modal

| | Industry | Us today | Severity |
|---|---|---|---|
| Image input | yes | yes (#36, vision model integration works) | 1/10 |
| File upload (PDF/CSV) | yes | no | 3/10 |
| Web search tool | yes | **no** | **5/10** |
| Code interpreter | yes | not applicable for a food logger | 0/10 |

**Why web search would be a real lever.** Right now the AI
estimates macros from training data + the user's description. A
web search tool ("look up Tru Fru strawberries macros on the
brand site") would let it ground numbers in current sources.
Joe's #97 episode literally hit this case.

### 9. Observability

| | Industry | Us today | Severity |
|---|---|---|---|
| Structured logs | yes (DataDog / Honeycomb) | console.log only | 4/10 |
| Error tracking | Sentry / similar | none — we have the auto-bug reporter but that's surface noise | 5/10 |
| Trace replay | yes | none | 3/10 |
| Auto-bug filing | rare | yes (#79) — overkill in some ways | -2/10 (we have MORE than industry here) |

**Why this is mostly OK for one user.** Joe doesn't have an SRE
team. Vercel logs + browser devtools are enough for him to
diagnose. Sentry's free tier would still help — first-class
errors with stack traces. The auto-bug reporter we have is a
hack that's actually quite useful but generates noise.

### 10. Architecture

| | Industry | Us today | Severity |
|---|---|---|---|
| Hosting | scalable compute | Vercel Hobby — 60 s function cap, no cron, no queue | **6/10** |
| Database | scale-out + replicas | NocoDB Cloud **free** — 5 req/s cap | **10/10** |
| Async workers | yes | none | 4/10 (only matters if we move to async chat) |
| CDN / cache | yes | Vercel edge for static; nothing for API | 4/10 |
| Auth | OAuth / SSO | none — Joe-only, no auth | 0/10 (single user) |

**Why the 5 req/s cap is THE problem.** Every other dimension
above either depends on this being solved (reliability,
streaming, tool latency) or is downstream of it. Days of
defensive code haven't fixed it because they CAN'T — the cap is
the cap.

---

## Severity-ranked gaps

In order of how much they hurt Joe today:

| Rank | Dimension | Why | Severity |
|---|---|---|---|
| 1 | **NocoDB 5 req/s cap** | Source of every "Diary hung", "chat hung", "multi-day outage" Joe has reported | 10 |
| 2 | **Token-by-token streaming** | "Response feels alive" is the single biggest perceived-quality difference vs Claude.ai | 9 |
| 3 | **Visible throttle errors** | We expose backend pain to user; industry hides it | 9 |
| 4 | **Multi-day outage recovery** | Direct consequence of #1; until #1 is fixed, this returns | 9 |
| 5 | **Tool latency under load** | 5-30 s tool calls during throttle; industry is <1 s | 8 |
| 6 | **Time-to-first-token** | We do 4+ NocoDB reads BEFORE calling the AI on every send | 8 |
| 7 | **Retry amplification** | `MAX_ATTEMPTS=8` × 5 rps = guaranteed cascade | 7 |
| 8 | **Regenerate / edit-resend** | Most-missed UX affordance vs Claude.ai | 6 |
| 9 | **Web search tool** | Would have prevented the #97 Tru Fru episode | 5 |
| 10 | **Error language polish** | "ThrottlerException" still leaks | 5 |
| 11 | **Sentry-grade error tracking** | Auto-bug reporter is hacky substitute | 5 |
| 12 | **Multi-step atomicity** | Partial bulk-save failures possible | 6 |

---

## Architectural decisions Joe needs to make

### A) Database (highest-leverage decision)

The 5 req/s cap is non-negotiable on NocoDB Cloud free. Options:

| Option | Cost | Effort | Pros | Cons |
|---|---|---|---|---|
| **A1: Upgrade NocoDB Cloud paid plan** | $19/mo (Team) → 60 req/s | ~0 (env var only) | No migration, keeps everything working | Ongoing cost; still on someone else's free-tier-quality infra |
| **A2: Self-host NocoDB** | ~$5/mo VPS (Fly.io / Railway) | 1 day (deploy + migrate URL) | Cheap, unlimited rps, full control | One more thing to babysit |
| **A3: Migrate to Supabase** | Free (well under their 500 req/s + 500MB) | 1-2 weeks (schema rewrite, attachment storage, all `nocodb.ts` rewritten) | Postgres, generous limits, real SQL, RLS for future multi-user, mature | Significant migration work; need to rewrite the data layer |
| **A4: Migrate to Turso / Neon / D1** | Free tiers very generous | 2-3 weeks | SQLite/Postgres-on-edge, great DX | Same migration cost as A3, less feature parity (attachments harder) |

**Recommendation: A1 in the short term, A3 in the medium term.**
A1 unblocks Joe immediately for $19/mo. A3 is the right
long-term answer because Postgres + RLS lets Joe ever share the
app with anyone (family, etc.) and gives us proper schema
migrations.

### B) Hosting

Vercel Hobby is fine for now. The `maxDuration: 60` on chat
works. We don't need cron jobs (no background work).

If we later add token streaming for the chat content, we need
to make sure the function can hold the stream open up to the
full reply duration (~60 s for a long-tool turn). Vercel
streams within `maxDuration` are OK. No change needed unless
we exceed 60 s consistently.

**Recommendation: stay on Vercel Hobby. Reassess only if we hit
the 60 s wall.**

### C) Async architecture (queue + workers)

Industry-standard for chat apps. For a single-user app, this is
**over-engineering**. The synchronous "POST /api/chat returns
streamed response" model is fine for Joe.

**Recommendation: skip. Don't build a queue.**

### D) Observability

Free Sentry account would give us proper error tracking + stack
traces. The existing auto-bug-reporter (#79) is a clever hack
but generates noise (every red banner becomes a row in NocoDB,
which is the very table we're trying to take pressure off).

**Recommendation: add Sentry free tier, remove the auto-bug
reporter once Sentry is wired up. Net reduction in NocoDB
writes + better error visibility.**

### E) Backend swap (Render / Fly instead of Vercel)

Would give us longer function timeouts, persistent connections,
proper background workers. **Not needed at our scale.** Vercel
Hobby's serverless model is fine.

**Recommendation: no.**

---

## Proposed 4-phase roadmap

### Phase 1 — Stop the bleeding (1-2 days, no infra change)

Goal: reduce NocoDB request volume below the 5 req/s cap by
fixing the request-storm bugs identified in #107.

1. **#107 fix**: gate `fetchTodayContext` + `fetchSavedMealsContext`
   on `isCasualUserMessage` — skip the fetch, not just the
   prompt string. (~10 lines)
2. **Debounce visibility + focus listeners** in `Chat.tsx` to
   250 ms — drop the iOS PWA-resume burst from 3 fetches to 1.
3. **Lower `MAX_ATTEMPTS` from 8 → 3** in `api/_lib/nocodb.ts`.
   The retry ladder consumes more bucket slots than it saves.
4. **Coalesce chathistory paginated read** — the chat handler
   and client both fetch chathistory; pass the handler's
   result back to the client in the SSE final event so the
   client doesn't re-fetch.

Expected impact: typical "Hello" message drops from 5–7
NocoDB hits to **2–3**. Joe's day-to-day chat should stop
hitting the wall.

### Phase 2 — Architecture fix (1 day if A1, 1-2 weeks if A3)

Goal: get permanently below the 5 req/s cliff.

5. **Database decision (A1 vs A3)**.
   - A1 (upgrade): 30-min change, $19/mo. Buys 60 req/s.
   - A3 (migrate to Supabase): 1-2 weeks. Buys 500+ req/s and
     a path to multi-user. Joe's call.

If A1: Phase 2 is essentially "click the upgrade button + update
the .env.local URL". If A3: write a migration script, rewrite
`api/_lib/nocodb.ts` as `api/_lib/supabase.ts`, port the schema,
adapt attachment storage (Supabase Storage instead of NocoDB
attachments column).

### Phase 3 — Perceived-quality parity (1 week)

Goal: chat feels like Claude.ai.

6. **Token-by-token streaming of chat content.** OpenRouter
   supports streaming. The SSE plumbing exists; emit content
   tokens as `event: token` between phase events. Client
   appends to the in-progress assistant message bubble.
7. **Regenerate response button** under the last assistant
   message. Click → resubmit the prior user message.
8. **Edit-and-resend** on user bubbles. Pencil icon → restore
   text to composer, truncate chat at that point, send.
9. **Search across chat history.** Cmd-F-style overlay. Pure
   client-side filter on the existing message list.

### Phase 4 — Polish + capability (ongoing)

Goal: close remaining capability gaps.

10. **Web search tool** for the AI. Brave Search / Tavily free
    tier. Would have prevented the #97 Tru Fru macros episode.
11. **Sentry integration** + retire the auto-bug-reporter.
    Net reduction in NocoDB writes, better error visibility.
12. **Multi-step atomicity for bulk tools.** Wrap
    `save_food_entries` / `update_food_entries` /
    `delete_food_entries` server-side: if N-of-M rows fail,
    surface as one atomic error, not a partial-success that
    confuses the AI.

---

## Recommended sequencing

The temptation is to skip Phase 1 and jump to Phase 2
(database). **Don't.** Even after the upgrade, the request
storms identified in #107 are real waste — fixing them is
cheap and makes the upgrade money go further. ~1-2 days for
Phase 1, then decide A1 vs A3, then Phase 3 streaming.

After Phase 3, Joe will be at **legit Claude.ai-equivalent
perceived quality** for chat (streaming, regenerate, edit) on
top of a database that doesn't bottleneck him. Phase 4 is
discretionary.

## Question for Joe

1. **Phase 1 fixes**: ship now? (~1-2 days, ~50 lines total)
2. **Database decision**: A1 ($19/mo upgrade, no migration) or
   A3 (Supabase migration, free, ~1-2 weeks)?
3. **Phase 3 streaming**: priority Y/N? (this is the
   "feels like Claude" lever)
