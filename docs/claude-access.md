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
approve <DEVICE-CODE>                    approval code for pairing one of Joe's devices
access                                   is the API enforcing? who am I?
```

Meal is breakfast, lunch, dinner, snack or drink. Default times: breakfast
08:00, lunch 12:30, dinner 18:30, snack 15:00, drink 10:00. Omitted macros are
sent as 0; pass real numbers. `CAL_BASE` env points it at another deployment.

## Who can call the API (lockdown, 2026-10-26)

Joe: "Yeah you can lock it down." Before this, every `/api/*` route ran as
Supabase service_role for anyone who knew the URL (food log, chat history,
saved meals, dev notes; `/api/chat` also spends OpenRouter credit).

**Now every route (`chat`, `chat-event`, `chathistory`, `entries`, `meals`,
`devnotes`, `upload-images`) needs one of these, or it gets 401:**

- **A device key**, header `x-device-key`, sent by the app on every request
  (`src/lib/device-auth.ts`, attached in `withAuthHeader` in `src/lib/api.ts`).
  Key = `<deviceId>.<HMAC-SHA256(secret, deviceId)>`, where the secret is
  `DEVICE_KEY_SECRET` if set, else the server-only `SUPABASE_SERVICE_ROLE_KEY`.
  Stateless: nothing stored server-side, no env var needed. Kept in
  localStorage, so a paired device never asks again.
- **The Claude agent token**, header `x-agent-token` (above).

A Supabase `Authorization: Bearer` JWT does **not** count: with
`SUPABASE_ANON_KEY` unset the adapter falls back to service_role for any
Bearer header, so accepting one would be a bypass.

**Why device keys and not Supabase Auth (Phase E).** Phase E needs Vercel env
vars (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_ANON_KEY`) and
Supabase dashboard settings, and its magic link opens in Safari, not in the iOS
app's WebView, so the app never gets the session without a native deep-link
rebuild. Plus the storage-RLS-before-JWT ordering gotcha. For a single-user
app, a per-device key issued by the server is proportionate: no secret in the
bundle, no rebuild (the iOS shell loads the production URL), no env changes.

**Pairing.** `/api/access` (rewritten in `vercel.json` into the entries
function, because the project is at Vercel Hobby's 12-function cap; a 13th
file made deploy 0b22a79 fail; add no new `api/*.ts` files, put code in
`api/_lib/`).
- Until **2026-10-29 12:00 EDT** a device without a key gets one automatically
  on first load. Joe's phone and browsers pair themselves silently the next
  time he opens the app. (Trade-off: until then, someone who read the bundle
  could enroll too. Kept short for that reason.)
- After that, a new device, or one whose storage was wiped, shows **Pair this
  device** with a device code like `ABCDE-FGHJK`. Joe gives Claude the code;
  Claude runs `node cal.mjs approve ABCDE-FGHJK` and gives him the 8-character
  approval code; he types it once. Codes are HMACs (40 bits), device-specific,
  verified statelessly.

**Escape hatches (Vercel env, no code change):** `API_AUTH_ENFORCE=0` turns
enforcement off; `API_ENROLL_OPEN=1` reopens automatic enrollment;
`REVOKED_DEVICES=ID1,ID2` revokes devices; setting or changing
`DEVICE_KEY_SECRET` revokes every device key (all devices re-pair).

**Supabase itself.** The live bundle contains no Supabase URL or anon key
(Phase E env is unset). Direct REST and GraphQL calls without a key get 401.
The `attachments` bucket is private (public object URLs return "Bucket not
found"); photos load only through ~2h signed URLs the API hands to callers
with a key. Tables have RLS with `owner_only` policies per the Phase C
migration (not re-verified 2026-10-26: no DB access from the mini PC);
service_role, which only the server holds, bypasses it.

## No "planned" entries

The app has no planned-vs-logged concept: every row is a logged entry and
counts toward the day. Don't add meal-plan rows for future days unless Joe
wants them counted as eaten.

## Weights, saved foods, totals, chat (2026-11-30)

Joe: "We need a way for you to check my weight. The app should have it too. We need a way for you to both read and write to and from the app."

- **Weights:** `/api/weights` and `/api/weights/:id` (rewritten into the entries function by `vercel.json`, which stays at the 12-function cap; code in `api/_lib/weights-route.ts`). Table `WeightSamples` (Weight_kg, Date, Source, HKUUID). The API speaks pounds and kilograms. A device key or the agent token, like every route. The app has a Weight card in Settings (log, trend, delete); with Apple Health connected, the readings it reads are uploaded to the same table by sample uuid. The app reads weight from Apple Health and does not write weight back to it.
- **cal.mjs** (on the mini PC, `C:\Users\<you>\.held\calorie\`): `weight list [from] [to] [--all] [--json]`, `weight add <date> <lbs> [note]`, `weight update <id> [--lbs N --date D]`, `weight delete <id>`, `totals <date>` (kcal, macros, by meal, latest weight), `foods list [search]`, `foods add "<name>" <calories> [--protein N --carbs N --fat N --tags a,b]`, `foods delete <id>`, `chat [n]` (last assistant messages), plus the entry commands above.
- **Not on the server:** targets and goals (calorie target, height, birth date) live in the phone app local settings; there is no table for them yet, so `totals` gives what was eaten, not the target.
- **Targets and profile (2026-11-30):** `/api/settings` (GET, PUT; `api/_lib/settings-route.ts`) holds daily kcal and protein targets, energy goal, height (cm), birth date, sex and weight. They sit in one DevNotes row (Type app-settings, hidden from the notes list) because a new table needs SQL that cannot be run from here; `scripts/migrations/2026-11-30-app-settings.sql` is the proper table for later. The app keeps its local settings as the working copy: first open with nothing on the server sends them up, after that the server wins on open and when the app returns to the front, and every save is pushed. The app has no activity-level setting (energy out is Mifflin-St Jeor BMR from the profile). cal.mjs: `targets get`, `targets set --kcal N --protein N [--goal-type --goal-kcal --height CM --birth D --sex --weight LB]`; `totals <date>` shows eaten against target and what is left.

### cal.mjs, complete control (2026-11-30)

Joe: "what, set it up so you can do everything" (after an add logged P0 C0 F0). Everything the app UI does goes through the device-token API:

- `add <date> <meal> "<item>" <calories> --protein N --carbs N --fat N [--fiber N --sugar N --sodium MG --qty N --unit U --note T --time HH:MM --desc T --food <saved food id> --photo <file>]`. It refuses to log without macros (`--macros-unknown` overrides). `--food` fills calories and macros from the saved food times `--qty` servings. Fiber, sugar, sodium, quantity and note have no columns, so they are written into the description as "Nutrients: ..." and "Note: ..." (shown in the app). `update <id>` takes the same flags, plus `--item --meal --date`; extras replace the Nutrients sentence as a whole. `delete`, `get`, `list`.
- `totals <date>` (eaten, macros, by meal, latest weight, target and what is left), `targets get|set`, `weight ...`, `foods list|add|update|delete` (saved foods; there are no separate recipes in the app; `--photo`), `chat [n]`, `ask "<message>" [--photo file --date D]` (sends a message to the app assistant, which uses the app own model lookup, and prints its reply; it may log entries as in the app, and the exchange appears in the app chat), `health` (what the server knows of Apple Health).
- **Source column:** the API cannot add columns. Paste `scripts/migrations/2026-10-26-food-entries-source.sql` once in the Supabase SQL editor; until then Claude rows are recognised by their citation marker.
- Fiber, sugar and sodium as real columns would need another migration; not done.
