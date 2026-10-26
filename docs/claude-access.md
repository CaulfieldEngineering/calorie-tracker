# Claude access to the food log

Added 2026-10-26 at Joe's request: "I want to keep the app but it'd be nice if
you could add data into the same interface." Claude agents on the mini PC (and
the Sunday meal-planning session) read and write the same `FoodEntries` rows
the Diary shows. Nothing changes for the app.

## How it works

- **Same routes, opt-in mode.** `/api/entries` and `/api/entries/:id` accept an
  `x-agent-token` header. Without that header they behave exactly as before
  (the web app and the iOS app never send it). With a wrong token: 401.
- **Same create logic.** Agent bodies use the chat tool's snake_case shape
  (`title, description, meal, calories, protein_g, carbs_g, fat_g, datetime,
  ai_confidence, citations`) and go through `normalizeArgs` +
  `saveEntryFieldErrors` from `api/_lib/tools.ts`, the in-app assistant's own
  write path. So Title, Description (markdown, dish bolded), Meal, macros,
  AI_Confidence and the UTC `DateTime` come out identical in shape. The Diary,
  the summary card and the Apple Health sync (client-side, day-by-day
  reconciliation over all of a day's rows) treat them like any other entry.
- **`datetime` must carry an offset** (`2026-10-27T12:30:00-04:00`); the server
  has no client clock to infer one from.
- **Source marker.** Agent-created rows get `FoodEntries.Source = 'claude'`
  (migration `2026-10-26-food-entries-source.sql`; NULL = the app). Not shown
  in the UI; the app has no source convention for entries.
- **Guard rail.** Agent PATCH/DELETE refuse rows whose Source is not `claude`
  (403) unless `?force=1`, which is only for when Joe asks Claude to change one
  of his own entries. Agent GETs skip the 30s server cache.
- **Auth.** Only the token's SHA-256 is server-side (committed in
  `api/_lib/agent.ts`; `CLAUDE_AGENT_TOKEN_SHA256` in Vercel env overrides it).
  The token itself is in `C:\Users\<you>\.held\calorie\token.txt` on the mini PC,
  not in git, not in Dropbox. To rotate: write a new random token there, set
  `CLAUDE_AGENT_TOKEN_SHA256` to its hash in Vercel, redeploy.
  It is a custom header rather than `Authorization: Bearer` because a Bearer
  header switches the Supabase adapter into user-JWT mode.

## CLI (mini PC)

`node C:\Users\<you>\.held\calorie\cal.mjs ...`

```
list <date> [--to <date>] [--json]       entries for local day(s), with totals; Claude rows tagged [claude]
get <id> [--json]
add <date> <meal> "<item>" <calories> [--protein N --carbs N --fat N] [--time HH:MM] [--desc "md"] [--confidence low|medium|high]
update <id> [--item --desc --meal --calories --protein --carbs --fat --date --time] [--force]
delete <id> [--force]
```

Meal is breakfast, lunch, dinner, snack or drink. Default times: breakfast
08:00, lunch 12:30, dinner 18:30, snack 15:00, drink 10:00. Omitted macros are
sent as 0; pass real numbers. `CAL_BASE` env points it at another deployment.

## Known open issue (not fixed here)

Every `/api/*` route is callable by anyone who knows the URL, with no secret:
Supabase auth is off and the routes run as service_role, so the full food log,
chat history, saved meals and dev notes can be read, changed or deleted, and
`/api/chat` spends OpenRouter credit. Closing it needs the app itself to send a
credential (Phase E login, or an app key), which is Joe's call.

## No "planned" entries

The app has no planned-vs-logged concept: every row is a logged entry and
counts toward the day. Don't add meal-plan rows for future days unless Joe
wants them counted as eaten.
