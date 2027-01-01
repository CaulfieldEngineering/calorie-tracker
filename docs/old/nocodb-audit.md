# NocoDB root-cause audit (devnote #107)

**Mandate:** stop adding defensive layers. Find the actual bug.

**Status:** investigation complete, fix proposed, no code shipped this turn.

## TL;DR

**NocoDB Cloud is fine.** A clean GET + POST round-trip succeeds in
~400ms. **What we missed: the free plan caps us at 5 requests per
second.** Every typical user action in this app issues **6–18
NocoDB requests in well under one second**. We have been
self-DDoS'ing for weeks, and every defensive layer we added (retry
ladder, circuit breakers, caches, fallbacks) made it WORSE because
they all multiply or hide request count.

The fix is not another layer. It is to **stop sending so many
requests**.

---

## Step 1 — NocoDB raw probe

Script: `scripts/nocodb-probe.mjs` (kept in tree for reproducibility).

### GET `/api/v2/tables/<FoodEntries>/records?limit=10`

```
Status:  200       (492 ms)
Headers:
  date              Fri, 22 May 2026 01:56:02 GMT
  content-type      application/json; charset=utf-8
  content-length    15004
  x-ratelimit-limit       5     ← five
  x-ratelimit-remaining   4     ← after one GET
  x-ratelimit-reset       1     ← seconds
Body:
  { list: [...10 entries...],
    pageInfo: { totalRows: 33, page: 1, pageSize: 10,
                isFirstPage: true, isLastPage: false } }
```

### POST one row + DELETE cleanup

```
POST:   200 (347 ms)   body { Id: 46 }
        x-ratelimit-remaining 3 (after the POST)
DELETE: 200            (cleanup successful)
```

**Confirmation:** NocoDB is healthy. The bug is in our app's request
volume against a **5-rps bucket** that refills every second.

We never saw this `x-ratelimit-limit: 5` header in any prior
investigation because our retry layer caught the 429s and we never
inspected the raw response headers on a successful call.

---

## Step 2 — request count per user action

### Action: "send Hello in chat" (single SSE call to `/api/chat`)

```
Server-side sequence inside one /api/chat invocation:
  1. persistMessage(userMsg)                  → 1 POST  (ChatHistory)
  2. listAllRecords(chathistory)              → 1-3 GET (paginated; Joe has 200+ rows = ≥2 pages)
  3. fetchTodayContext()         [parallel]   → 1 GET  (FoodEntries)
  4. fetchSavedMealsContext()    [parallel]   → 1 GET  (Meals)
  5. (AI call — no NocoDB)
  6. persistInline(assistantMsg)              → 1 POST (ChatHistory)
                                                 ───────
                                            total: 5–7 NocoDB requests
```

(2)+(3)+(4) fire in fast succession because `Promise.all` on
(3,4) starts the moment (2) resolves. Inside the same second:
**4 reads in parallel** (the chathistory paginated read may
itself be 2 sequential calls, but the second one and the
context fetches all pile in).

**Bucket math:** 4–5 reads in <500 ms → 1 retry-loop hit
(8 attempts × backoff) once the throttler kicks in → easy 12+
NocoDB hits for ONE "Hello".

### Action: "open Chat tab" (PWA returns to foreground)

```
Chat.tsx mount sequence:
  1. mount effect (line 476): listChatMessages          → 1-3 GET (paginated)
  2. visibilitychange→'visible' listener (line 314):    → 1-3 GET again
  3. window 'focus' listener (line 331):                → 1-3 GET again

Both visibilitychange and focus fire on iOS PWA resume.
                                                 ───────
                                            total: 3–9 GETs in <300 ms
```

This alone can blow the bucket BEFORE the user even sends a
message. Joe's "Diary is hung" reports may often start from
HERE — Chat mount fires 9 requests, throttler kicks in, Diary
opens 1s later and gets 429'd by the still-cold bucket.

### Action: "open Diary tab"

```
Diary.tsx mount effect:
  1. listEntries({from, to})                  → 1 GET via /api/nocodb/entries
     (which internally does listAllRecords → 1 GET unless paginated)
                                                 ───────
                                            total: 1 GET
```

Diary itself is well-behaved in isolation. The problem is
that the Chat tab's listeners are STILL ACTIVE while the user
is on Diary (the Chat component unmounts but its effects from
the prior session are still in the call stack? No — they
detach on unmount. But the prior session's burst may still
be retrying). The retry storms from the Chat burst spill into
the next second's Diary fetch.

### Action: "AI tool call (save_food_entry)"

```
Inside executeTool for save_food_entry:
  1. createRecord                              → 1 POST (FoodEntries) [serialised]
  2. listRecords (to fetch the row back)       → 1 GET  (FoodEntries)
                                                 ───────
                                            +2 NocoDB requests per save
```

Multiplied by N entries in `save_food_entries`. The
`update_food_entries` path is even worse — it does a `listRecords`
to fetch the existing row BEFORE each update for guardrail
validation (#97), plus the actual update, plus a re-read to
return the updated row. That's **3 NocoDB requests per row in
a bulk update**.

### Retry amplifier

`api/_lib/nocodb.ts:MAX_ATTEMPTS = 8`. When a 429 comes back,
we retry up to **8 times** with exponential backoff. Each
retry consumes a bucket slot. So one user-visible "request"
can be 8 NocoDB hits.

```
1 user message → 5 logical requests → if any one 429s
              → up to 8 retries that request
              → 5 + 7 = 12 NocoDB hits AT LEAST
              → the retries themselves trigger more 429s
              → the breaker (#102) only opens after 3 in a row
              → realistic worst case: 20–30 NocoDB hits for one "Hello"
```

---

## Step 2b — the #105 "context suppression" was theatre

The casual-message check (`isCasualUserMessage`) gates **prompt
injection** (line 1199 of `api/chat.ts`):

```ts
const systemPrompt = buildSystemPrompt(
  messageIsCasual ? '' : todayContext,        // ← only blanks the STRING
  messageIsCasual ? '' : savedMealsContext,
  ...
)
```

But the **fetches** ran at line 1126, BEFORE the casual check:

```ts
await Promise.all([                            // ← fires unconditionally
  fetchTodayContext(...),                      // ← NocoDB GET FoodEntries
  fetchSavedMealsContext(),                    // ← NocoDB GET Meals
])
```

For every "Hello" we hit NocoDB twice for data we then throw
away. The defensive code looked like it was preventing the
storm. It was not.

---

## Step 2c — the write semaphore (#99) only serialises WRITES

Confirmed by reading `api/_lib/nocodb.ts:140-156`. The
`serialiseWrite` helper wraps `createRecord`, `updateRecord`,
`deleteRecord`, `uploadDataUrl`. **Reads (`listRecords`,
`listAllRecords`) bypass it entirely.**

That means the Promise.all(fetchTodayContext, fetchSavedMealsContext)
fires both reads in parallel. With the paginated chathistory
read also in flight, **3+ parallel reads** is normal — half
the 5-rps bucket gone in one tick.

---

## Top 3 root causes, ranked by evidence

### #1 — `fetchTodayContext` + `fetchSavedMealsContext` fire on every chat send, even casuals

**Evidence:** see Step 2b above. Each costs 1 NocoDB request.
Together with the user-message persist + history paginated
read + assistant-message persist, every chat send is 5+ NocoDB
hits in <1 s. This alone explains every "chat hangs / Diary
hangs after sending" symptom.

**Why #1:** it is the single highest-frequency source of
unnecessary requests, and we have already classified the
messages where it's unnecessary (`isCasualUserMessage`).
The infrastructure is already in place; we just didn't gate
the FETCH on it.

### #2 — visibility + focus listeners both trigger a chathistory refetch

**Evidence:** `src/pages/Chat.tsx:313-341`. iOS PWA resume
typically fires BOTH events back-to-back. Plus the mount
effect runs on remount. 3 chathistory fetches in <300 ms is
the floor; with pagination it's 3–9 NocoDB hits before the
user has done anything.

**Why #2:** these are the cross-device sync from #89 — useful
but currently unbounded. They should dedupe within a short
window and/or use a cached-then-bg-refresh strategy.

### #3 — 8-attempt retry ladder amplifies every 429

**Evidence:** `api/_lib/nocodb.ts:106 MAX_ATTEMPTS = 8`. With
exponential backoff, a single failed 429 can chew through 8
bucket slots over ~30 seconds, contributing to the next 429,
and so on. The retry layer is making throttle storms last
longer.

**Why #3:** retry is the wrong response to "I'm over my
rate limit". The right response is **wait, then resume**.
Our retry layer is configured for transient network blips,
not for a hard per-second cap.

---

## Proposed surgical fix for #1 (highest impact, smallest change)

### Pseudo-diff

```diff
 // api/chat.ts ~line 1118
 
+    const messageIsCasual = isCasualUserMessage(currentUserMessage)
+
     phase("Reading today's diary…")
     let todayContext = ''
     let savedMealsContext = ''
     let todayDegraded = false
     let mealsDegraded = false
-    await Promise.all([
-      (async () => {
-        try {
-          todayContext = await fetchTodayContext(body.clientNow)
-        } catch (err) { todayDegraded = true; ... }
-      })(),
-      (async () => {
-        try {
-          savedMealsContext = await fetchSavedMealsContext()
-        } catch (err) { mealsDegraded = true; ... }
-      })(),
-    ])
+    // #107 — skip context fetches entirely for casual messages.
+    // The previous #105 gate only blanked the prompt strings;
+    // the underlying fetches still ran and contributed to the
+    // NocoDB rate-limit storm.
+    if (!messageIsCasual) {
+      await Promise.all([
+        (async () => {
+          try {
+            todayContext = await fetchTodayContext(body.clientNow)
+          } catch (err) { todayDegraded = true; ... }
+        })(),
+        (async () => {
+          try {
+            savedMealsContext = await fetchSavedMealsContext()
+          } catch (err) { mealsDegraded = true; ... }
+        })(),
+      ])
+    } else {
+      console.log('[chat] casual message — skipping today/meals NocoDB fetches')
+    }
 
     const { nowText } = inferTodayBounds(body.clientNow)
     ...
-    const messageIsCasual = isCasualUserMessage(currentUserMessage)  // remove duplicate later in file
     const systemPrompt = buildSystemPrompt(
       messageIsCasual ? '' : todayContext,
       messageIsCasual ? '' : savedMealsContext,
       ...
     )
```

### Impact

A "Hello" message goes from **5 NocoDB requests → 3** (drop
both context fetches). A burst of consecutive greetings drops
from ~15 NocoDB hits in 3 s (well over the 15/3s bucket) to
~9 — comfortably inside.

### Additional cheap wins from the same investigation (NOT shipping this turn — for Joe's review)

The audit also makes obvious that:

- (#2) The visibility+focus listeners should dedupe — currently
  they can fire two listChatMessages in <100 ms on iOS PWA
  resume. A single 250 ms debounce drops 3–9 GETs to 1.
- (#3) The retry ladder is too aggressive for a 5-rps cap.
  Lowering `MAX_ATTEMPTS` from 8 to 3 and capping max delay
  at ~3 s would let the breaker engage faster and stop the
  cascade.
- We could also coalesce the chathistory paginated read into a
  single `listChatMessages` call shape that the chat handler
  shares with the client (currently the client also fetches it
  via `/api/chathistory`, which calls listAllRecords again).
  One server-cached snapshot per request would halve our
  history reads.

---

## Question for Joe

**Do you agree #1 is the root cause we should fix first?**

If yes, the surgical change above is a ~10-line edit, no new
abstractions. We'd then watch production logs to see if the
rate-limit pressure drops, and decide whether #2 and #3 are
still needed.

If no, we wait for direction before touching code.
