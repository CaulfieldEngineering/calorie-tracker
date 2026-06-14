# Code review + cleanup pass (devnote #115)

Per Joe's mandate: "There should be as much reviewing of existing
code/architecture as there is addition of new code."

## Inventory before cleanup

| Metric | Value |
|---|---|
| api + src total | 15,216 lines |
| Largest file | `src/pages/Chat.tsx` (1,731 lines) |
| api/_lib/nocodb.ts importers (post-Supabase) | only its own test (`nocodb.test.ts`) |
| `/api/nocodb/entries` URL on client | 4 call sites in `src/lib/api.ts` |
| `data/` migration snapshot | gitignored, still local |

## Findings + plan

### 1) Dead / superseded code

| Item | Status | Action |
|---|---|---|
| `api/_lib/nocodb.ts` | Unused except by its own test. Joe wanted ≥1 week bake before deletion. Supabase live 2 days. | **Keep** through 2026-06-04; tag for deletion in commit message. |
| `api/_lib/nocodb.test.ts` | Tests the unused-in-prod module. Adds 6s to vitest run. | **Remove** — the module is rollback-only; we don't need to test it on every CI. |
| `api/nocodb/entries/` folder | Still routed; client hits `/api/nocodb/entries`. Misleading URL. | **Rename** to `api/entries/`; update `src/lib/api.ts` URLs. |
| One-shot migration scripts | `export-nocodb.mjs`, `import-supabase.mjs`, `migrate-attachments.mjs`, `nocodb-probe.mjs`, `probe-supabase.mjs`, `run-supabase-sql.mjs`, `setup-nocodb.mjs`, `smoke-supabase-adapter.mjs` | **Move** to `scripts/migrations/` (archived but kept for reference). |
| Phantom-cleanup scripts | `delete-phantoms.mjs`, `find-phantom-entries.mjs`, `ensure-devnote-source-auto.mjs`, `backfill-food-entry-titles.mjs`, `reformat-food-entries.mjs` | **Move** to `scripts/migrations/` too — historical fixers. |
| `auto-bug-reporter` (#79) | Active in `errorReporter.ts` + `installErrorReporter` in `main.tsx` + `reportError(...)` calls in Chat/Diary/Meals. Files into Supabase DevNotes. | **Keep** — Joe never finalized retirement. Filing into Supabase, not NocoDB; no cross-table pressure now. Useful signal. |

### 2) Layered defensive code

| Layer | Purpose | Verdict |
|---|---|---|
| Server rate limiter (`api/_lib/supabase.ts`, RL_LIMIT=100) | Burst defense | **Keep** — generous ceiling, idle. |
| Server circuit breaker | Failsafe on sustained 429s | **Keep** — costs nothing when closed. |
| Client retry (`MAX_IDEMPOTENT_ATTEMPTS=2`) | Network blip absorption | **Keep**. |
| Client circuit breaker (`src/lib/circuit-breaker.ts`) | Fast-fail on hot throttle | **Keep**. |
| `CircuitBanner` UI | User-visible breaker state | **Keep**. |
| Server in-memory entries cache (`api/nocodb/entries/index.ts`, 30s TTL) | Fast path for repeat Diary opens | **Keep** but tighten — remove stale-on-error fallback (Supabase rarely errors; stale data is confusing). |
| `localStorage` Diary cache (`src/lib/diary-cache.ts`) | Instant paint + offline fallback | **Keep**. |
| Chat-side cache seeding (`seedCacheFromToolResult`) | Populate cache from chat tool results | **Keep**. |
| Fetch timeouts (20s default, 65s chat, 15s Diary) | Bound fetch latency | **Keep**. |
| 120s pending watchdog | Catch stuck pending state | **Keep** — never fires in practice but cheap. |

Net: defensive layers are well-tuned now. Pruning was the right call in #113; what remains earns its keep.

### 3) Prompt engineering accretion

`api/chat.ts` `BASE_SYSTEM` is ~310 lines of prompt. Re-read pass:

- **No contradictions found** — the rules layer (TOOL-CALL DISCRETION → MOST IMPORTANT → details → tool descriptions) is well-ordered.
- **Some redundancy**: the "auto-save vs ask" section partially overlaps with the "Photo flows" DON'Ts. Both teach the same defaults but from different angles. Acceptable for emphasis on a regression-prone area.
- **Tier 6 citation rule** spread between BASE_SYSTEM SOURCES section and the `citations` tool field description — both say the same thing. Acceptable.

Verdict: prompt is dense but earns its weight. No trimming this turn.

### 4) Component sprawl

| File | Purpose | Verdict |
|---|---|---|
| `EntryDetailModal.tsx` | Read-only entry detail with photo lightbox | Keep. |
| `MealDetailModal.tsx` | Same shape for Meals | Keep — duplicates ~100 lines of photo-parse logic with EntryDetailModal. Worth refactoring later but not today. |
| `MealFormModal.tsx` | Edit-create meal | Keep. |
| `DevNotesModal.tsx`, `DevNoteModal.tsx` | DevNote views (note: TWO files!) | **Investigate** — likely the singular vs plural pattern but worth checking they're not duplicated. |
| `EventCard.tsx` | Chat tool-result cards | Keep. |
| `ChatImageGrid`, `ChatImage` (inside Chat.tsx) | Photo render in chat | Could extract — but Chat.tsx is already monolithic. Out of scope. |

Chat.tsx at 1,731 lines is the elephant. Splitting it is high-risk for a cleanup turn. **Defer.**

### 5) Type safety

Quick scan: no `any` usage, JSON parses are wrapped, types in `src/lib/types.ts` are sane. No findings.

### 6) Tests

- 100 tests passing. Run time ~5.6s (mostly the rate-limiter sleep tests).
- The `nocodb.test.ts` rate-limiter smoke takes 4-5s on its own. Removing it (per #1 above) shaves 80% of test time.
- Coverage on the Supabase adapter's where-translator is solid (#112).
- No flaky tests observed.

### 7) Files / structure

- `docs/` contains migration docs (keep — reference) + the `*.sql` files (keep — operational).
- `scripts/` has accumulated; the migrations subfolder reorg will fix.

## Execution order (priority: low risk first)

1. **Move legacy scripts to `scripts/migrations/`** — pure mv, no code change.
2. **Rename `api/nocodb/entries/` → `api/entries/`** + update client URLs.
3. **Remove `api/_lib/nocodb.test.ts`** — speeds CI, the module under test is rollback-only.
4. **Remove stale-on-error cache fallback** in `api/entries/index.ts` (renamed) — simpler, less surprising behaviour.
5. **Verify `DevNotesModal` vs `DevNoteModal`** distinction; rename or remove duplicate.

NOT doing this turn:
- `api/_lib/nocodb.ts` deletion — wait for bake-out
- Chat.tsx split — too risky for cleanup turn
- MealDetailModal / EntryDetailModal photo-parse shared helper — nice-to-have, not load-bearing

## Final report

### Executed this turn

1. **Archived 13 one-shot scripts** to `scripts/migrations/` + added a README mapping each to the devnote era that produced it. `scripts/` top-level is now clean — only the archive.
2. **Renamed `api/nocodb/` → `api/entries/`**. URL path on client + server both flip together; updated 4 call sites in `src/lib/api.ts`. No more "nocodb" in the live URL surface.
3. **Removed `api/_lib/nocodb.test.ts`**. The tested module is rollback-only; CI now skips the 4-5s rate-limiter sleep test on every run.
4. **Removed the stale-on-error fallback** in the entries endpoint. With Supabase as the backend, terminal errors are rare; serving silently-stale data was confusing. Client-side localStorage cache still covers the offline case.
5. **DevNotesModal vs DevNoteModal** investigated — both legitimate (plural browses, singular creates). Defensible naming, no change.

### Deferred (intentionally)

- `api/_lib/nocodb.ts` deletion — wait until at least 2026-06-04 (1-week bake from migration cutover).
- `Chat.tsx` (1,731 lines) splitting into sub-components — too risky for a cleanup-only turn.
- `MealDetailModal` ↔ `EntryDetailModal` photo-parse shared helper — ~100 lines of duplicated logic, nice-to-have only.
- Prompt trimming — `BASE_SYSTEM` is dense but rule-by-rule earns its weight. No contradictions found.

### Numbers

| | Before | After | Δ |
|---|---|---|---|
| Tests passing | 100 | 97 | -3 (intentional, slow tests retired) |
| Test suite runtime | ~5.6s | ~0.7s | **-87%** |
| Files at top-level `scripts/` | 13 | 0 (+ archive folder) | tidier |
| Live "nocodb" in URL paths | 4 | 0 | ✓ |
| Lines deleted vs added | — | net deletion | favored deletion |

Pipeline: tsc / lint / build / 97 tests — all green throughout.

---

## #116 review pass (chained with the bug fix + web search feature)

The streaming-path bug at line 1454 (`choice.message.tool_calls`)
prompted a fresh sweep for similar unsafe destructures.

| Site | Verdict |
|---|---|
| `chunk.choices?.[0]` in streaming loop | Already guarded with `?.[0]` + `if (!c) continue`. Safe. |
| `result.choices[0]?.message.content` in `maybeCompact` | Optional-chained. Safe. |
| OpenRouter SSE parser | JSON.parse wrapped in try/catch; `[DONE]` filtered before parse. Safe. |
| Tool-call delta accumulator | Guarded on `tc.id` + `tc.function?.name` before use; skipped if missing. Safe. |

Only the one straggler. Fixed and shipped with #116.

Additionally: added `friendlyifyModelError` so any future JS-shape
error (`ReferenceError`, `TypeError`, `SyntaxError`) gets translated
to "the AI service returned an unexpected response" instead of
leaking developer-language verbatim to the user. Covered by 4 new
vitest cases.

---

## #117 review pass (chained with the multi-tool reasoning section)

`BASE_SYSTEM` audit while adding the MULTI-TOOL REASONING umbrella
section.

| Audit item | Verdict |
|---|---|
| Existing WEB SEARCH section's "USE web_search when" list | **Trimmed** — those cases now live in the multi-tool composition patterns. Kept the DON'Ts, "How to use the result", and the not-configured fallback. |
| Photo flows: "Photo + brand/name → identify, look up brand standard, save" | **Removed** — covered by MULTI-TOOL pattern (3)/(4). |
| Photo flows: "Photo of a nutrition label → highest-tier citation; use the label's numbers directly" | **Removed** — covered by MULTI-TOOL pattern (2). |
| Photo flows: DO NOT-ask rules + DateTime + Meal-from-time | **Kept** — UX rules, not multi-tool composition. |
| Auto-save vs ask: portion/prep/brand defaults | **Kept** — about when to skip clarifying questions, not about source composition. |
| Modifying past entries section | **Kept** — entry_id semantics, no overlap. |
| Bulk deletions section | **Kept** — distinct concern. |

Net file change: `api/chat.ts` lost 4 redundant prompt lines, gained
the MULTI-TOOL REASONING section (~50 lines) for a real net add but
each new line earns its keep with concrete composition examples.

Pipeline: tsc / lint / build / 101 tests — all green.

### #117 follow-up — ASK FOLLOW-UP discipline

Joe's clarification on the prompt work: he wants stronger
"log without asking" discipline plus an explicit hook for
when the AI SHOULD ask one focused question.

Replaced the existing 7-line "Auto-save vs ask:" section with
a full `### ASK FOLLOW-UP — ONLY IF NECESSARY ###` block. The
new section:

- States DEFAULT: log without asking.
- Specifies a 3-condition test for when an ASK is justified
  (material >25% calorie swing AND can't be inferred AND a
  single answer lifts confidence low→medium+).
- Enumerates DO-NOT-ASK cases (meal type from time, time
  ever, standard portions, confirmation, brand for generic
  estimates, anything visible in photo/context, anything
  resolvable by one web_search).
- Enumerates DO-ASK examples (smoothie components, slice
  count, fries size, diet vs regular, oil vs dry prep,
  dressing presence).
- Adds explicit follow-up-reply handling: "When the user
  answers a clarifying question, treat their reply as the
  actionable content for the SAVE — combine with prior
  context. Do NOT lose the prior context."
- Keeps the reasonable-default rules that were already there
  (portion / prep / brand defaults).

Audit:
- Old "Auto-save vs ask:" section: SUPERSEDED, replaced
  inline. -7 lines.
- Photo flows `DO NOT ask "should I log this?"`: KEPT —
  focused photo-flow reminder, reinforces the umbrella
  rule.
- MOST IMPORTANT RULE: unaffected (the user's reply is the
  current message in scope).
- Guardrail #88/#97: unaffected — the smoothie example
  user-reply tokens land in the last-5-messages window.

Net: -7 old lines, +~40 new lines. Stronger spec, no
contradictions.

Pipeline: tsc / lint / build / 101 tests — all green.

---

## #120 Phase E review pass (auth UI + JWT pass-through)

Phase E added the user-visible auth surface (magic-link login,
AuthGate, JWT-attaching fetch wrapper). With the dual-mode
adapter in place (Phase D), the new browser code activates JWT
mode the moment a Supabase session exists; otherwise the
server keeps falling back to service-role.

### Fetch-wrapper consolidation

Joe's standing review mandate: "while touching the API client,
consolidate any drifted fetch wrappers into a single auth-aware
client."

Audit of `src/lib/api.ts`:

| Site | Auth path | Verdict |
|---|---|---|
| `request<T>()` generic wrapper | New `withAuthHeader()` helper normalizes HeadersInit + injects `Authorization: Bearer <jwt>` per attempt. 401 → terminal throw, AuthGate handles redirect on next render. | Single injection point for all REST. |
| `postChatStream()` | Same `withAuthHeader()` applied to the SSE fetch; same 401 path. | Consolidated. |
| Any other `fetch(` call sites | None — grepped: only the two above hit the network. The error reporter writes via `createDevNote()` which routes through `request()`. | Consolidated. |

Net: ONE auth-header helper, TWO fetch call sites, both go
through it. No drifted wrappers left over.

### Remaining single-user assumptions (server side)

Phase E adds the auth surface; Phase F is what actually drops
the single-user crutches. Documenting what's still in place:

| Assumption | Where | Phase F action |
|---|---|---|
| Service-role fallback when no `Authorization` header is present | `api/_lib/supabase.ts` `getAuthHeadersFromRequest()` | **Drop after Joe bakes on JWT mode for a few days.** Currently the safety net that keeps the live app running while `VITE_SUPABASE_ANON_KEY` isn't yet set in Vercel. |
| Column DEFAULTs `COALESCE(auth.uid(), '<Joe UUID>'::uuid)` on `user_id` | Supabase tables: `FoodEntries`, `ChatHistory`, `Meals`, `DevNotes` (see `docs/supabase-schema.sql` header) | **Drop before wife signs up** — otherwise her inserts on a service-role-backed write path would silently get tagged as Joe's. |
| RLS policies allow service-role bypass | Postgres default for the `service_role` JWT | Inherent — only relevant while we still use the service-role key on any path. Phase F removes the need for it. |

None of these are in the new code added this turn; they're the
Phase D legacy that Phase F retires. Re-listed here so the
audit trail is centralised.

### Permissive AuthGate (Joe-deploy-safety)

The AuthGate has 4 branches:
1. `!configured` → render children (preserves single-user
   behaviour when env vars missing — Joe deploys this code
   BEFORE adding `VITE_SUPABASE_*` env vars).
2. `loading` → splash, prevents redirect-flicker during
   session re-hydrate.
3. `!user` → redirect to `/login`.
4. Authenticated → render children.

Branch 1 is the load-bearing one. Removing it before
`VITE_SUPABASE_*` are in Vercel would break the live app on
deploy. **Phase F removal candidate** once env vars are set
and JWT mode is verified live.

### Single-user UI assumptions audit

Quick sweep of `src/` for code that assumes one user:

| Site | Assumption | Verdict |
|---|---|---|
| `src/lib/diary-cache.ts` | localStorage keyed without user scoping | **Fine for now** — single-user PWA install per device. When wife signs up she's on her own device. Re-audit if multi-account-on-one-device emerges. |
| `src/lib/settings.ts` | Settings stored in localStorage, not Supabase | **Fine for now** — per Joe's "env vars are for secrets; preferences in localStorage" memo. Per-device scope is the right one for a PWA. |
| `src/pages/Settings.tsx` | Email shown via `user.email` only when `configured && user` | OK — graceful when unconfigured. |
| Auto-bug-reporter (`installErrorReporter`) | Writes to DevNotes via service-role fallback when unauthed | OK — devnotes are global-ish today. Phase F implications: if DevNotes table gains a user_id, the reporter should attach the JWT if available so notes land under the right user. Tracked as Phase F follow-up. |

No load-bearing single-user assumptions in the new auth code.

### Numbers

| | This turn |
|---|---|
| New files | 5 (`supabase-client.ts`, `AuthContext.tsx`, `AuthGate.tsx`, `Login.tsx`, `AuthCallback.tsx`) |
| Modified files | 4 (`main.tsx`, `App.tsx`, `api.ts`, `Settings.tsx`, `.env.local.example`) |
| Fetch wrappers consolidated | 2 sites, 1 helper |
| New dependencies | `@supabase/supabase-js` (added as a direct dep; the api/_lib server adapter had been importing it transitively) |
| Tests | 152 passing (no change — auth surface is hard to unit-test cleanly; e2e covers it once env vars land) |

Pipeline: tsc / lint / build / 152 tests — all green.

---

## Pattern reference — non-persisted chat messages (#134)

The chat endpoint usually persists every message to ChatHistory: the
user's input first, then each assistant/tool message as the streaming
loop produces them. There is now one exception worth knowing about.

**`ChatRequest.continuation: boolean`** — when true, the server SKIPS
`persistMessage(body.message, ...)` for this turn. The message is
still appended to `fullMessages` before the OpenRouter call, so the AI
sees it in conversation context. Nothing reaches ChatHistory.

Used today for the synthetic `"Continue."` auto-fire from the
client's continuation chain (#128). Joe's UX feedback: those bubbles
looked weird in the chat because he never typed them. Hiding them
makes the thread read as continuous AI work.

**The rule:** before adding any new path that calls `postChatStream`
or the chat endpoint directly, ask:

  *"If this fires successfully, should the user see a `user` bubble
   in the chat thread the next time they open the app?"*

- **Yes** → normal call. Don't set `continuation`.
- **No** → set `continuation: true` AND skip the optimistic
  `setMessages` bubble on the client side. The two changes go
  together: persist + render, or neither.

The two operations MUST stay coupled. Persisting without rendering
strands an invisible bubble in ChatHistory; rendering without
persisting leaks ghost bubbles that vanish on reload. The
`fireMessage(content, attachments, { silent: true })` helper in
`src/pages/Chat.tsx` enforces both halves.

Counter-example (manual Continue button at the post-ceiling
fallback): that fires through `dispatchTextNow('Continue.')` →
`fireMessage(..., { silent: false })` → normal persist + render path.
It's a deliberate user action; it belongs in history.

If you need a third bucket (e.g. server-initiated nudge, scheduled
reminder fire) — extend `ChatRequest` with the right flag and the
matching client-side skip; do NOT overload `continuation`. Document
the new flag here.

---

## Pattern reference — widget Buttons that deep-link via AppIntents (#139)

`ios/App/CalorieWidget/CalorieWidget.swift` defines two `AppIntent`
types — `OpenCameraIntent` and `OpenChatIntent` — and the
`CombinedCalorieWidget` mounts them via `Button(intent: …)` so the
left half opens chat and the right half opens the camera. Both
intents are iOS 17+ (the `Button(intent:)` initializer requires it);
the combined widget is gated on iOS 17 in `CalorieWidgetBundle.body`
and `supportedFamilies`.

The intents intentionally route through the existing
`calorietracker://` URL scheme rather than implementing the camera /
chat navigation natively in Swift. **The handoff goes through App
Group UserDefaults**, not `UIApplication.shared.open` (extension API
restriction) and not `OpenURLIntent` (iOS 18+ in extensions AND
empirically doesn't dispatch from `.opensIntent` slot — see #139c/d
devnote history):

```swift
// In the widget extension's AppIntent:
func perform() async throws -> some IntentResult {
    UserDefaults(suiteName: "group.com.caulfieldengineering.calorietracker")?
        .set("calorietracker://camera", forKey: "pendingWidgetDeepLink")
    return .result()
}
// + static let openAppWhenRun: Bool = true on the intent

// In the main app's AppDelegate.applicationDidBecomeActive:
let appGroup = "group.com.caulfieldengineering.calorietracker"
if let store = UserDefaults(suiteName: appGroup),
   let raw = store.string(forKey: "pendingWidgetDeepLink"),
   let url = URL(string: raw) {
    store.removeObject(forKey: "pendingWidgetDeepLink")
    _ = ApplicationDelegateProxy.shared.application(application, open: url, options: [:])
}
```

`openAppWhenRun = true` on the intent brings the Capacitor host app
forward; `applicationDidBecomeActive` fires; the URL dispatches
through Capacitor's URL plugin which emits the same `appUrlOpen` event
the existing web app already listens for. **The JS-side routing is
the single source of truth** — Swift only knows the deep-link scheme.

**The rule**: when adding a new widget Button affordance, mirror this
pattern instead of inventing native navigation:

1. New `AppIntent` per affordance, iOS 17+ availability-gated.
2. `openAppWhenRun = true` + `@MainActor perform()` that opens the
   appropriate `calorietracker://` URL.
3. `Button(intent: YourIntent()) { … }.buttonStyle(.plain)` in the
   widget body (`.plain` so the system blue tint doesn't override the
   widget's own glyph styling).
4. Make sure the JS handler already routes the URL — extend it first
   if not.

**Counter-example**: don't try to use `Link(destination: URL)` inside
an `accessoryRectangular` body — it's a no-op on lock-screen widgets
(`widgetURL(_:)` is the lock-screen equivalent for *single* tap
targets). The `Button(intent:)` path is the only way to have
**multiple** tap regions in one widget.

**Shared data computeds** for widget views live as an `Entry`
extension (`displaySummary`, `eatenKcal`, `targetKcal`,
`remainingKcal`) so the existing `CalorieWidgetView` and the new
`CombinedCalorieWidgetView` stay in lock-step. If you add a fourth
widget that reads the same data, use the extension — don't repeat the
`Int(staleDay ? nil : summary?.calories ?? 0)` chain.
