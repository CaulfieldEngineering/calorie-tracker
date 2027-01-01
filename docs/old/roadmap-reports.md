# Roadmap — Weekly + Monthly Progress Reports (devnote #125)

Status: **planned, not started.** Roadmap doc only — no code yet.

Filed: 2026-05-28. Devnote: #125 (Type=feature, Severity=medium, Status=open).

---

## Why now

Joe uses the app daily, but the *only* aggregation surface today is the Diary tab's day / week / month view — raw totals, no narrative. There's no "how did this week go vs your target" or "you're down 2.1 lb since last month" rollup. A periodic report fills that gap without the user having to compute it themselves.

Joe's framing: *"weekly and monthly reports. Like automatic emailed or available in app reports on Sunday or the 1st etc, covering calorie deficits, start/end weight, goals progress etc"*.

Two delivery surfaces:

- **In-app** — a Reports screen showing the latest report + a back-list of previous ones, plus the current week/month "in progress" snapshot so Joe can check progress mid-period.
- **Emailed** — push to the user's account email on cadence (Sunday morning / 1st of the month).

## Cadence

| Report | Default schedule (UTC) | Default local interpretation |
|---|---|---|
| Weekly  | `0 12 * * SUN` | Sunday 7 AM EST / 8 AM EDT |
| Monthly | `0 12 1 * *`   | 1st of month, same time |

Cadence is hard-coded for v1. Per-user customisation (different day, different time, opt out of one or both) lives in Settings later.

## Report contents

The same six sections render both in-app and as the email body:

1. **Calorie deficit / surplus** — per-day eaten vs daily target, summed for the period. Single headline number ("You averaged a 380 kcal/day deficit this week") plus the per-day bar.
2. **Macro adherence** — % of days that hit the protein target; week/month averages of P / C / F vs targets. Bonus: pie chart of macro split.
3. **Start / end weight** — first + last weight reading in the period + delta. Requires weight tracking — see the [Dependencies](#dependencies) section.
4. **Goals progress** — if `user_preferences.target_weight_kg` and `weight_change_goal` are set, show progress toward the target (lb to go, weeks at current rate).
5. **Meal patterns** — breakdown by meal slot (Breakfast / Lunch / Dinner / Snack / Drink) showing % of total kcal and most-logged-titles within each slot.
6. **Streaks / consistency** — days logged vs total days in the period, longest current streak, comparison to prior period.

Both surfaces share one report generator (see [Implementation outline](#implementation-outline)) that emits structured JSON; the in-app React view and the HTML email template are both projections of the same payload.

## Dependencies

Reports v1 can ship only once these are in place:

### a) Weight tracking

Currently NO weight data is captured. Three options, in order of preference:

| Option | Description | Effort |
|---|---|---|
| **Apple HealthKit read** (from #119) | Pull `bodyMass` samples directly from HealthKit on the iOS app. Zero manual logging. | Already on the #119 roadmap |
| **Manual chat log** | "I weigh 180 lb today" → AI extracts → writes to a new `weight_logs` table | ~1 day |
| **Settings input** | Weight field in Settings; tapping logs a `weight_logs` row | ~half day |

**Recommended:** ship manual chat log + Settings input as the floor (so reports work pre-#119), then let #119 take over automatically. Both write to the same `weight_logs` table.

```sql
CREATE TABLE weight_logs (
  id           bigserial PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  weight_kg    numeric(5,2) NOT NULL,
  logged_at    timestamptz NOT NULL DEFAULT now(),
  source       text NOT NULL DEFAULT 'manual', -- 'manual' | 'chat' | 'healthkit'
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_weight_logs_user_logged ON weight_logs(user_id, logged_at DESC);

-- RLS (post-#120):
ALTER TABLE weight_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "owner_only" ON weight_logs
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
```

### b) Weight + goal targets

Extend `user_preferences` (created in #120 Phase B):

```sql
ALTER TABLE user_preferences ADD COLUMN target_weight_kg numeric(5,2);
ALTER TABLE user_preferences ADD COLUMN weight_change_goal text;
  -- enum check: 'lose' | 'maintain' | 'gain'
ALTER TABLE user_preferences ADD COLUMN weekly_rate_goal_kg numeric(4,2);
  -- e.g. 0.45 for ~1 lb/week
```

UI: Settings → new "Goals" section with the three inputs.

### c) Multi-user (#120)

Reports are per-user. The query layer reads via the authenticated client; RLS does the filtering. Reports cannot ship before #120 Phases B–E land, because every row scan needs `user_id` scoping.

### d) Scheduled jobs

Vercel Cron Jobs (free tier on Hobby — up to 2 cron schedules) run serverless functions on cron expressions. Add to `vercel.json`:

```json
{
  "crons": [
    { "path": "/api/cron/weekly-report",  "schedule": "0 12 * * SUN" },
    { "path": "/api/cron/monthly-report", "schedule": "0 12 1 * *" }
  ]
}
```

Each cron path is a serverless function that:
1. Queries `auth.users` (via service-role since cron has no JWT) for all opted-in users.
2. For each user: generates the report payload + persists it to a new `report_runs` table.
3. Sends the email via Resend.

```sql
CREATE TABLE report_runs (
  id           bigserial PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind         text NOT NULL,         -- 'weekly' | 'monthly'
  period_start date NOT NULL,
  period_end   date NOT NULL,
  payload      jsonb NOT NULL,         -- the structured report
  email_sent_at timestamptz,           -- null = not delivered yet / disabled
  email_message_id text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_report_runs_user_kind ON report_runs(user_id, kind, period_start DESC);
```

The in-app Reports screen renders by reading from `report_runs`. Single source of truth.

### e) Email delivery

Supabase's built-in mailer is auth-focused (confirmations, magic links) — not suitable for transactional / marketing-style email at scale. Two reasonable options:

| Provider | Free tier | API |
|---|---|---|
| **Resend** (recommended) | 100 emails/day, 3000/month | Simple `POST /emails` with React-email or plain HTML |
| SendGrid | 100/day forever | More features but heavier API |

For Joe's field-test scale (1-5 users × 5 reports/month = ~25 emails/month), Resend's free tier is dramatic overkill. Add `RESEND_API_KEY` env var, server-only.

### f) HTML email template

A single React-email or hand-rolled HTML template renders the report payload. Mobile-first (most mail is opened on phone). Sections:

- Header: Calorie Tracker logo + date range
- Hero card: deficit total + weight delta + streak
- Per-day kcal bar (rendered as PNG via Quickchart.io or inline SVG)
- Macro adherence row (3 mini-bars)
- Goals progress (only if user has set them)
- Meal pattern table
- Footer: link back to the in-app report + unsubscribe link

Email open + click tracking out of scope for v1.

## Implementation outline

Roughly **1–1.5 weeks** for the full feature. Phases are sequential — each leaves a working partial.

| Phase | Work | Effort |
|---|---|---|
| 1 | `weight_logs` table + manual logging (Settings input + chat tool) + simple weight history view | 1 day |
| 2 | `user_preferences` columns + Settings UI for target / goal / weekly rate | half day |
| 3 | Report generator (single function): takes `(user_id, period_start, period_end)`, returns the 6-section JSON payload. Pure read-only against existing tables. | 1–2 days |
| 4 | In-app Reports screen — list of past reports + "this week so far" live snapshot | 1 day |
| 5 | `report_runs` table + cron handlers that call the generator and write payloads | half day |
| 6 | Resend integration + HTML email template | 1–2 days |
| 7 | Settings: per-user cadence opt-in / opt-out, unsubscribe link landing | half day |
| 8 | Testing + edge cases (no data in period, single-day reports, time-zone correctness, leap months) | 1 day |

## Sequencing

Reports depend on prior work. Reasonable order, all assuming #120 (multi-user) is in flight:

1. **#120 Phases B–E ship** — RLS + auth + per-request adapter (in progress as of 2026-05-28).
2. **Reports Phase 1+2** — weight tracking minimum viable + goal targets.
3. **Reports Phase 3+4** — generator + in-app view (weekly only).
4. **Reports Phase 5+6** — Vercel cron + Resend email (weekly only).
5. **Reports Phase 7+8** — monthly cron + settings polish + edge cases.
6. **#119 Apple Health** — HealthKit weight read replaces manual logging when iOS lands. Both feed the same `weight_logs` table; the user sees one continuous trend.

## Out of scope for v1

- Per-user cadence customisation beyond on/off (different day of week, different time of day).
- Body composition (lean mass, body fat %) — needs HealthKit; folded into a v2 alongside #119.
- Photo-based progress (transformation pics) — separate feature if Joe wants it later.
- Comparison reports ("this week vs last week" overlay) — possible but adds report-runner cost; defer.
- PDF export.
- Sharing reports to other people (coach view).
- Push notifications instead of email (require app to be installed; defer past #119).
- A/B testing on report layout or send-time optimisation.

## Open questions for Joe to decide later

- Day of week for weekly report (Sunday default vs Monday recap of prior week).
- Time of day (early morning so it's read with coffee, or end of week).
- Tone — clinical numbers, or conversational "hey, here's how your week went"?
- Whether to include the AI's own commentary in the email (probably yes; AI can write a one-paragraph summary from the payload — cheap, valuable, but adds an OpenRouter call to the cron path).
- What happens when a user has zero data in the period — skip the email entirely, or send a "nothing logged" check-in?
- Imperial vs metric — Joe is US so default to lb for weight, but keep metric in the DB.

## Cross-references

- Depends on: **#120 Multi-user** (`docs/roadmap-multi-user.md`) — RLS + user_preferences table.
- Benefits from: **#119 Native iOS app + Apple Health** (`docs/roadmap-ios-native.md`) — auto-weight from HealthKit replaces manual logging.
- Architecture: `memory/architecture.md` (PWA + Vercel + Supabase). Vercel Cron + Resend slot in without changing the deploy story.
