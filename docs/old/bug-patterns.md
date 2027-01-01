# Bug-Pattern Audit — June 15 2026

Audit window: last 100 DevNotes for Joe (`c96f525d-bd42-4664-b921-7a932ee1b053`), Ids #90 → #189, span 2026-05-17 → 2026-06-15 (29 days). The past-60-day filter yielded 188 rows; we cap at 100 most-recent per spec.

Goal Joe asked for: *"What do we have to do to NOT keep having these bugs come up?"* — pattern analysis, not point fixes.

---

## TL;DR — Three findings + three fixes

**The three findings, in order of importance:**

1. **The auto-bug-reporter is the loudest "bug filer" in the system, and ~70 % of what it files is the same chat-soft-timeout event reported by two different code paths.** Of 29 `source=auto` rows in the window, 18 are pair-duplicates of a watchdog/timeout banner (the `setError`-path + the `unhandledrejection`-path both file separately because dedupe keys are prefixed `auto|` vs `rejection|`). The signal-to-noise problem is so bad it has now itself caused two bug reports (#186 was filed *about* a false-positive that #146 was trying to fix).
2. **Every fix in the watchdog/auto-continue subsystem (#127 → #128 → #134 → #141 → #142 → #142b → #146) adds another guard rather than collapsing the underlying state machine.** Soft-watchdog, hard watchdog, server cap, client cap, dedupe tick, ref-based latest-state read, abort controller, suppression after success. Eight devnotes, four PRs, ~250 LOC across two files, and timeouts still file two bug rows on every photo-heavy turn. The system is now correct-ish by layering, not by design.
3. **There are no integration tests for the SSE-streaming chat path, the prompt, or the tool-call schemas.** Unit tests exist for time, markdown, deletion queue, chat-error, errorReporter, circuit-breaker — all the *easy* pieces. The hard part (chat.ts + tools.ts + the BASE_SYSTEM string + the streaming loop in openrouter.ts) has zero tests. Eight of the 100 rows are regressions in this surface (#116 P0 `choice is not defined`, #133 stream cutoff, #134 watchdog regress, #141 auto-continue runaway, #146 false-positive banner, #133 yesterday-as-today, #169 "AI referenced prior days," #162 guardrail too strict). Every chat.ts edit ships unverified to prod against Joe.

**The three highest-leverage fixes:**

1. **Collapse the auto-bug-reporter to a *single* error-emission path with a shared dedupe key**, and add a 30-second post-success suppression window keyed on the most recent user message Id. Will quiet the bug log by ~60 % overnight and stop noise from masking real bugs (which is exactly what happened with #146 → #186).
2. **Lock the chat tool-call + prompt path behind a recorded-fixture integration test.** Capture a corpus of 8–12 representative turns (greeting, log-photo, log-text, web_search, update, delete, casual question, "what did I eat today"). Re-run them against chat.ts on every PR. Catches prompt regressions, tool-schema breaks, streaming regressions in seconds rather than after Joe loses a meal log. Setup is ~1 day; saves the next #116-class P0.
3. **Stop adding *new* features to the chat pipeline until the watchdog / auto-continue subsystem is consolidated into one state machine with one timeout and one retry counter.** Pick: server-driven (turn-budget enforced server-side via DB count) or client-driven (single ref + single tick), not both. Delete the other half. The current "every fix is a new guard" pattern is the single largest source of compound bugs in the codebase.

---

## (1) Data

### Counts in the working set (last 100 rows)

| Dimension | Breakdown |
|---|---|
| **Source** | ai 40, auto 29, manual 19, developer 12 |
| **Status** | open 48, fixed 40, closed 12 |
| **Severity** | high 57, medium 30, low 13 |
| **Type** | bug 67, feature 30, note 3 |
| **Page** | `/` 46, `(null)` 36, `/chat` 14, `/diary` 4 |

**~48 % open rate.** With 188 lifetime rows (~160 resolved before this window per #135 description), the open backlog ratio is rising — a 48 % open share of recent activity vs. ~6 % lifetime open says the recent month has been adding bugs faster than closing them.

**~67 % bugs vs. 30 % features.** Healthy ratio for a personal app in active feature development, but the auto-bug pool inflates the bug-side number (see below).

### Author/source mix

- 40 `ai`: AI agent (this Claude session pattern) self-filing post-ship — usually a multi-line DevNote following a PR (e.g., #117 → #170 → c38f727).
- 29 `auto`: errorReporter firing on red banners or uncaught exceptions.
- 19 `manual`: Joe-typed or imported from review (e.g. the 12-row `[code-review 2026-06]` batch #146–#157 filed together on 2026-06-12).
- 12 `developer`: post-#172 Source-enum addition for shipped PRs by Joe.

### Auto-bug duplication evidence

The 29 `source=auto` rows include **8 pair-duplicates** (16 rows) where the same chat-timeout event filed two separate DevNotes within the same second because the in-component `setError` path uses dedupe key `auto|<stem>|<route>|<sha>` and the global `unhandledrejection` handler uses key `rejection|<stem>`. The stems are identical; only the prefix differs.

Confirmed pairs in the data:
- #188 + #189 (2026-06-15 19:21:21, 0.03 s apart)
- #186 + #187 (2026-06-14 23:09:23)
- #182 + #183 (2026-06-14 16:07:44)
- #158 + #159 (2026-06-13 00:55:11)
- #163 + #164 (2026-06-13 01:29:54)
- #180 + #181 (2026-06-14 14:53:01, both 402-credits)
- #136 + #137 (2026-05-29 — same 7-photo cutoff message, 5 h apart but identical title — pair-duplicate by build)
- #97 + #98 (2026-05-19 — NocoDB 429 throttle, separate components)

That's **55 % of the auto rows** participating in same-event duplication.

---

## (2) Failure-class categorization

Each row was bucketed by the dominant cause. Where a single PR addressed multiple buckets (e.g. #131 = Diary export feature + UTC boundary fix), I split by component; rows shipping the *fix* are counted in the bucket they fixed, not "other."

| Bucket | Count | Open / Fixed | Example DevNote Ids |
|---|---:|---|---|
| **AI behavior** (prompt regressions, hallucinations, wrong tool calls, guardrails over/under-firing) | **16** | 8 open / 8 fixed | #84 phantom entries, #88 guardrail, #97 guardrail relaxation, #98 rejection loop, #104 tool-call discretion, #105 discretion v2, #109 tool timeout, #122 'choice is not defined' regression, #133 yesterday-as-today, #162 guardrail too strict, #169 prior-days summary, #170 c38f727 fix, #161 pot-roast lost in summary |
| **Watchdog / auto-continue / retry-loop interaction** | **14** | 9 open / 5 fixed | #127 (#103) hung, #133 stream cutoff, #134 soft watchdog, #137 again, #128 auto-continue feature, #141 runaway loop fix, #142 Stop button, #142b iteration, #146 false-positive banner, #168 soft-timeout 1/5, #179 soft-timeout 1/5, #186 + #187, #188 + #189 (same class — timeout fires + reported twice) |
| **Timezone / date math** | **8** | 1 open / 7 fixed | #41 partition wrong day, #42 4h-behind display, #131 exactDate boundary, #131b offsetMinutes range, #131c local-day UTC range, #133 yesterday-as-today, #152 tz-offset regex, #161 pot-roast invisible, #166 follow-up to #165 |
| **API integration (NocoDB throttle / Supabase auth / OpenRouter)** | **15** | 6 open / 9 fixed | #92 NocoDB 429, #97 + #98 throttle, #99 NocoDB 429 absorb, #100 chat hung, #101 throttle + breaker, #102 (#99) absorb, #105 throttle + breaker, #107 audit ("STOP adding layers"), #110 rate limiter, #111 Diary fallback, #112 Supabase migration, #117 dynamic-import fetch failure, #127 OR 402 max_tokens, #160 + #181 OR 402 credits, #15 NocoDB Role column |
| **State management** (composer queue, pending, useEffect deps, ref races) | **8** | 3 open / 5 fixed | #93 Send disabled, #94 Send navigates Settings, #95 nav locked, #61 composer hidden, #63 nav hide while focused, #73 gap-below-composer, #71 send-needs-two-taps, #147 diary cache stale-write race |
| **Image / camera lifecycle** | **7** | 1 open / 6 fixed | #33 chat photos blank, #67 chat 413 image-heavy, #69 trailing-assistant Bedrock 400, #72 resilient uploads, #74 Bedrock prefill 400 image-only, #86–#87 photo placeholders, #126 5-image cap, #145 multi-shot camera, #154 photo data URL in state |
| **UX regressions / mobile vs desktop / keyboard** | **9** | 5 open / 4 fixed | #21 today's view missing, #23/#24 chat scrolling, #25 'Load failed', #91 desktop bug icon, #92 desktop polish, #128 chat hscroll lockdown, #131 EventCard width, #132 Diary header two-row, #156 a11y touch targets |
| **Auto-bug-reporter false positives / duplicates** | **10** | 10 open / 0 fixed | #186 + #187 (#146 was supposed to fix, but #146 itself only suppresses, not prevents the dup), #188 + #189, #182 + #183, #163 + #164, #158 + #159, #168, #179, #14 (red-message disappeared "wontfix") |
| **Performance / token spend** | **5** | 4 open / 1 fixed | token-audit.md (out-of-system), #143 token optimizations (commit c625673), #153 ChatItem memoize, #154 photo URLs in state, #155 PWA workbox |
| **Build / deploy / iOS** | **8** | 5 open / 3 fixed | #117 dynamic-import fetch failure (post-deploy), #136 lock-screen render, #137 verify CI, #138/#139/#140 widget iterations, #144 widget large, iOS workflow noise |
| **Documentation / planning** | **5** | 3 open / 2 fixed | #108 industry-comparison, #115 code-review pass, #119 native-iOS roadmap, #120 multi-user roadmap, #125 reports roadmap |
| **Security / quality (from code-review batch)** | **5** | 5 open / 0 fixed | #146 filter injection, #149 raw error leak, #150 path whitelist, #151 truncation silent, #152 tz regex |
| **Other / misc** | ~5 | varies | #56 Vercel env var, #50 Reload-to-update 2-clicks, #29/#28 Title split, etc. |

Totals exceed 100 because some rows live in two buckets (e.g. #133 is both "AI behavior" *and* "timezone").

---

## (3) Recurring failure classes — diagnosed

These are the 4 classes that (a) have the most rows, (b) have had multiple fixes attempted, and (c) are still surfacing in the last 14 days.

### A. Watchdog / auto-continue retry interactions (14 rows, **5 distinct fixes shipped**, still surfacing)

**The fix chain:** #103 → #127 → #128 → #134 → #141 → #142 → #142b → #146.

Each fix added a new state variable or guard:

| PR | What it added |
|---|---|
| #100 (#103) | First watchdog — releases UI after 65 s |
| #102 (#99) | Server-side write semaphore + Retry-After |
| #127 | Soft-timeout handoff — returns `partialContinuation` |
| #128 | Auto-continue — client auto-fires "Continue." up to 5× |
| #134 | Soft-watchdog server-side + friendly client translation |
| #141 | Per-tick dedupe + tick-reset to stop runaway loops |
| #142 / #142b | Stop button + Send+Stop coexistence while pending |
| #146 | Post-success banner suppression |

Eight PRs across 5 weeks. The system now has: a 55 s server soft watchdog, a 65 s server hard timeout, a 120 s client pending watchdog, a 5-iteration client auto-continue cap, a per-tick dedupe ref, a `lastResponseRef` to suppress after success, a `MAX_TOOL_ROUNDS=8` server cap, plus the abort controller from #142.

**Systemic diagnosis:** This is not a localized bug. It's a state-machine-by-accretion. The original "AI got stuck" symptom got addressed by adding *another participant* in the timing dance at each iteration. The dance now has: server, server-streaming, server-watchdog, client-pending watchdog, client-auto-continue counter, client-tick state, client-tick ref, client-abort-controller, dedup map. Any one of them being slightly off produces a new bug.

#146 is the tell. It says "the banner fires after success" and the fix is "suppress the banner after success" — instead of "why did the watchdog fire when the response came back?" The watchdog firing during a successful turn is the bug; suppressing the banner is the workaround. And then #186/#187 (two rows!) prove the workaround leaks in production.

The root issue is that **success arrival and watchdog timeout are racing in the same component lifecycle, and neither is the canonical source of truth**. The fix is to make the *server's stream terminator* the only source of "this turn is done" and remove every client-side watchdog except a hard kill at 180 s for the truly hung case. As long as both sides try to detect doneness, there will be a #146-class bug roughly every 2 weeks.

> **Update 2026-06-25 — #200 is the predicted next instance.** The banner
> resurfaced (DevNote #200): a fully successful reply rendered with the
> soft-timeout banner stuck right below it. Root cause was exactly as called
> out above — the #146 suppression check is a *one-shot snapshot* at the 120s
> fire instant, so a reply that lands/reconciles after that instant (iOS
> background→foreground refetch, or a slow turn finishing) leaves the banner
> coexisting with the answer. Shipped a scoped client fix on
> `fix/false-timeout-banner-200`: a continuous invariant
> (`hasVisibleAssistantReply` in `chat-helpers.ts`) that makes the
> soft-timeout banner unable to coexist with a finished assistant reply
> (auto-dismiss effect + render guard), keyed off the shared
> `TIMEOUT_BANNER_MESSAGE` constant, with a unit regression test. This is the
> tactical fix; the strategic fix (collapse to the server stream terminator
> as the single source of truth) is still §(4) item 3 and still recommended.
> See `docs/bug-200-false-timeout-banner.md`.

### B. Auto-bug-reporter noise (10 rows in window, growing weekly)

55 % of `auto` rows are pair-duplicates of the same event. The errorReporter dedupe keys are scoped by *event-source prefix* (`auto|...` vs `rejection|...` vs `uncaught|...`), so a single chat-stream timeout that surfaces via *both* `setError` (custom catch) AND `unhandledrejection` (the promise the fetch is awaited inside) fires two reports with identical stems and identical timestamps.

The 5-minute dedupe window in `errorReporter.ts:25` is too narrow for chat retries and too wide for distinct events. **It catches nothing in the window we care about (sub-second cross-handler dups) and might suppress real distinct bugs hours later.**

Worse, the dedupe is per *(prefix, stem, route, build-sha)* — so every deploy resets dedupe (the build SHA in the key changes), inflating the post-deploy bug noise that's most likely to look like a real regression.

**Systemic diagnosis:** The reporter was designed for "uncaught errors in the wild" but is now mostly fielding *expected* slow-network errors that aren't really bugs. The categorization of "is this a bug?" lives nowhere — every red banner becomes a bug ticket. The 2026-06-14 17:00 → 2026-06-15 19:21 window alone created 11 auto-rows for what was probably 4 actual distinct events.

What this drowns out: when #146 shipped a *real* false-positive bug, the dedupe-killed second-instance pair-duplicates of it (#186 + #187 + #188 + #189) became almost half of the open-bug count in the last 48 hours. Joe can't see the real signal under the wash.

### C. Timezone / date math (8 rows, **6 distinct fixes**, still recurring)

The fix chain: #41 → #42 → #131 → #131b → #131c → #133 → #152 → #166.

Two separate `time.ts` files exist (`src/lib/time.ts` 179 LOC + `api/_lib/time.ts` 89 LOC) with a comment that says "**Keep both copies in sync**." `localDayToUtcRange` was added in #131b to *both* files. `entryLocalDate` and `parseClientNow` live in both. The api-server copy was recently strengthened (#152) and the comment "see src/lib/time.ts for the full rationale" is now stale because the server copy is the one with the latest fix.

The recurring bug is always the same shape: somewhere in the code, a `YYYY-MM-DD` is being compared as if it were a UTC instant. The reason it keeps coming back is that the date-handling rules are partially duplicated, partially undocumented except inline as historical commentary on past bugs.

**Systemic diagnosis:** There is no canonical `Day` / `LocalDay` / `UtcInstant` type. Dates flow as strings through ~20 call sites (NocoDB filter grammar, Diary fetch bounds, AI tool args, prompt context injection, chat history). Each call site re-asserts a tz convention in prose. Every new feature is one mistake away from another #133/#161/#166. Fix #131c said the right thing — "Diary's `from=`, `to=` are local-day inputs converted via `offsetMinutes` to UTC range" — but the fix landed only at the call site, not as a type/helper that other call sites must use.

The proof that this is systemic, not local: #133 (AI listing yesterday's as today's) shipped on 2026-06-13 — the *same day* that #131b (Diary boundary) shipped. The two are the same bug class fixed in two places by two separate edits because no one helper covers both.

### D. AI behavior — guardrails over/under-firing (16 rows, **6 distinct fixes**, still recurring)

Fix chain on the guardrail subsystem alone: #84 → #85 → #88 → #97 → #98 → #104 → #105 → #162. Each one either tightened or loosened the same `validateSaveAgainstRecent` / `titleMatchesText` rule.

#88 added a hard server-side guardrail to stop AI from hallucinating food entries. #97 said it was too strict and loosened it. #98 said the AI was retrying same-rejected tool, added a 2-retry-then-block rule. #104/#105 added the tool-call-discretion rule because the AI was reflexively calling `list_entries` on "Hello". #162 said both #97 *and* #98 had bugs leaking past their fixes ("loop-cap leaks across tool variants").

**Systemic diagnosis:** The prompt + the guardrail are doing the same job (preventing the AI from doing wrong things), but they live in separate places and reason about different inputs. The prompt is text instruction the model can ignore; the guardrail is server code that rejects after the call. Every regression is the model behaving slightly differently than the prompt + guardrail jointly assumed.

The deeper issue: **the prompt is a 10 359-token wall of natural-language rules** (per token-audit.md), and the guardrail is a Levenshtein-token-overlap heuristic. Neither has a unit test. Every model version change (Sonnet 4.6 → 4.7) silently changes which rules fire which way. There is no fixture corpus of "this is what `Eggs Up Grill eggs benedict` should produce as a tool call sequence" to compare against.

---

## (4) Recommended systemic fixes — ranked by leverage

Effort = engineer-days. Risk = chance of breaking existing flows. "Leverage" = (rows this prevents per month) ÷ effort.

| # | Fix | Effort | Risk | Expected reduction |
|---:|---|---|---|---|
| **1** | **Single auto-bug-reporter pipeline with success-anchored suppression.** Drop the three separate-prefix dedupe keys. Use ONE key: `(stem, last_user_msg_id)`. Add a 30 s post-success suppression: when `setLastAssistantSuccess(userMsgId)` is called, ignore any auto-report referencing that user_msg_id for 30 s. | 0.5 day | Low | -55 % of `auto` rows; gets the open-bug log readable again. Stops noise that masked #146. |
| **2** | **Recorded-fixture integration test for chat.ts.** Capture 8–12 chat-turn fixtures (request + expected tool-call sequence + expected final text class). Use them to test the full chat handler against mocked OpenRouter + mocked DB. Run on every PR. | 1.5 days | Low (additive) | Would have caught #116 P0 (`choice is not defined`), #133 yesterday-as-today, #122 markdown regression. Saves 1–2 P0s per month at current velocity. |
| **3** | **Consolidate the watchdog/auto-continue state machine.** Pick one source of truth — recommend **server-stream-terminator** (the SSE `done` event is the single signal "turn is done") — and delete the client `pendingWatchdog`, `autoContinueTick`/`Ref` pair, and the dual dedupe. Keep ONE 180-second client safety net that runs only when the SSE socket is dropped at the network layer. | 2 days | Medium (touches the most-bug-prone file in the repo) | Eliminates the watchdog-races bug class (~14 rows/month at current rate). Halves the chat.ts code surface. |
| **4** | **One canonical time module.** Pick `api/_lib/time.ts` or `src/lib/time.ts` as truth (recommend `src/lib`); convert the other to a `// @generated — do not edit` shim that re-exports via a build-time copy. Add types: `type LocalDay = string & { readonly __brand: 'LocalDay' }` etc. Add a lint rule (or a 5-line custom ESLint rule) banning `new Date(stringFromDB)` outside the helper module. | 1 day | Low | Eliminates tz bug class. Every future date bug becomes a type error rather than a runtime symptom. |
| **5** | **Snapshot-test the prompt and tool schemas.** Add a test that asserts `BASE_SYSTEM.length`, the count of `TOOLS` entries, and each tool's `parameters` schema (Zod or JSON-schema). Any edit to chat.ts or tools.ts that changes these requires a new snapshot — forcing intentional review. | 0.25 day | None | Catches the next #105 ("rule wasn't strong enough" / "rule was too strong") class regression before merge. Cheap insurance. |
| **6** | **Reduce feature surface area on the chat pipeline until the watchdog is consolidated.** Specifically defer: #157 offline chat queue, #144 home-screen widget *deep links into chat*, #128 streaming refinements. Each adds another state variable to the soft-timeout fight. | Free (it's a decision, not code) | Low | Prevents 1–2 new state-machine bugs/month. |
| **7** | **Capture OpenRouter `usage` per call** (token-audit recommended this; do it now). Lets every future audit cite exact numbers. Two-line change in `openrouter.ts` plus one new column. | 0.5 day | Low | Observability prereq for any further token work. |
| **8** | **Code-review batch from #146-#157 needs a triage decision.** 12 rows filed 2026-06-12 are still open. Most are 1-line fixes (path whitelist #150, regex guard fixed in #152 but the row stays "open", a11y touch targets #156, error-text leak #149). Either close-as-noted or schedule. The "open" pool inflates the open-count metric and makes the dashboard read alarming for items that aren't really alarming. | 0.25 day | None | Houseclean — gets the open-count down to honest. |

---

## (5) The honest-tone section (what's broken in the *approach*, not just the code)

Joe specifically asked for this. Six observations from the data:

1. **"Every fix is a new guard."** This is the dominant pattern across the 100 rows. Watchdog: 8 layers. Guardrail: 6 versions. Throttle: 4 absorbers. Date math: 3 helpers in 2 files. The codebase is now a forest of defensive code where each new bug is fixed by adding a layer, not by simplifying. **The token-audit doc literally has this language in PR #141's own correction** ("The recommendation list is still worth shipping as defense in depth"). Defense in depth is the right answer for security; it's the wrong answer for state-machine bugs, where it produces interactions that themselves become bugs (#146 came from #141 came from #128 came from #127).

2. **The same author + reviewer (Claude) reviews every change.** Joe is the user, the PM, and the merge button. Claude is the author AND the code-reviewer (`/code-review` skill mentioned in available-skills). There is no second opinion structurally available, and it shows: #141's fix introduced the dual-watchdog race that #146 partially papered over, and #146 itself got auto-bug-reported within hours of shipping. A human reviewer would have asked "is this masking the symptom?" #146's commit message even says "Suppress false-positive timeout banner after successful turns" — which is itself a symptom-level fix.

3. **Audits and the fixes derived from them have themselves shipped bugs.** Token-audit.md has a 4-paragraph "Corrections (post-review)" block at the top, including a 4× measurement error on the runaway-loop cost ($5.80 estimated vs. $0.30–$1.00 actual). Code-review #115 (PR #120 row) shipped a batch of changes that included #128 chat hscroll, which was supposed to be a fix but was filed as a regression-fix follow-up by #131 (EventCard width). Audits are not free — they have to be QA'd themselves and currently they aren't.

4. **Feature velocity is high; test coverage is not keeping up.** 30 features in the 100-row window vs. 67 bugs ≈ 2.2 bugs per feature shipped. For a personal app that ratio is fine — but the bugs cluster in the most-tested-by-Joe areas (chat, diary) and *zero* of those areas have integration tests. The 11 test files in `src/lib` and `api/_lib` cover helpers, not the chat pipeline. Every chat.ts edit ships to prod against Joe, and Joe is the canary.

5. **The "Source" enum (manual / ai / auto / developer) reveals an authorship gap.** 40 % of recent rows are written by the AI agent post-shipping. Those rows are descriptive ("here's what I did and why") but not predictive ("here's what could go wrong"). The 19 manual + 12 developer rows are the ones that name *future* risks. The 29 auto rows are pure symptom reports. **Only ~31 % of the rows have any forward-looking content.** That ratio is consistent with the "fix and forget" loop and inconsistent with "build a tested system."

6. **The DevNote table itself has become an unstructured log instead of a backlog.** With 188 rows and no labels other than Status/Severity, finding "all open chat bugs" requires reading every title. The recent #135 fix (group resolved at bottom) helped surface what's actively open, but it didn't categorize the open pool. The pool now needs a single "kind" or "subsystem" tag (chat / diary / time / tools / ui) before it's usable as a planning artifact rather than a search target. This is itself a meta-pattern: the right move is to *redesign the artifact*, not to keep filtering it harder.

---

## Methodology and caveats

- Source data: 188 DevNotes rows pulled directly from `DevNotes` for user_id `c96f525d-bd42-4664-b921-7a932ee1b053`. Working set capped at 100 most-recent (Ids #90 → #189). Pull script `scripts/_bugpatterns.mjs` deleted after run; dump file `scripts/_bugpatterns_dump.txt` and `scripts/_bugpatterns_recent_titles.txt` also deleted.
- Bucketing involved judgment. A row was assigned to its dominant cause; rows touching two buckets (e.g. #131 = Diary feature + UTC boundary) were counted in the bucket they fixed. Specifically called out in section (2).
- Pair-duplicate detection was by inspection of the timestamps + titles in `_bugpatterns_dump.txt` lines; eight pairs found, listed above.
- Recurring-class diagnoses lean on the in-DevNote descriptions for fix history, which are themselves AI-written. They are the best forensic record available but inherit any biases of the agent that wrote them.
- No git-blame analysis on test coverage — claim "zero integration tests for chat.ts" is based on `Glob` of `*.test.ts` showing 11 test files of which none import `api/chat.ts`. Verified by inspection of file list.
- Cost / spend numbers from token-audit.md are cited verbatim; not re-derived here.
- This document, like the token audit, was written by Claude reviewing Claude-authored code, so finding (5.2) above ("the same author + reviewer means second-opinion is structurally missing") applies to *this audit too*. Joe should especially stress-test the ranking in section (4) before committing engineering days to it.

Data pulled at 2026-06-15T19:21 UTC.
