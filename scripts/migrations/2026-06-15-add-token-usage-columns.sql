-- #190 — Add per-row token-usage columns to ChatHistory so future
-- audits work from real OpenRouter measurements instead of
-- 4-chars-per-token estimates (the #143 audit overstated TOOLS
-- savings 4× because it measured file source instead of on-wire
-- JSON; this fixes that class of error going forward).
--
-- Columns are nullable: legacy rows from before this migration
-- stay NULL; the server code (api/chat.ts persistMessage) detects
-- whether the columns exist at runtime and gracefully degrades
-- when they don't, so this migration can be applied any time.
--
-- HOW TO RUN: paste into Supabase Dashboard → SQL Editor → Run.
-- Verifies idempotent: re-running is a no-op (IF NOT EXISTS guards).
-- After running, restart the Vercel function (or wait for the next
-- cold start) so the tokenColumnsAvailable flag resets to true and
-- persistence resumes.

ALTER TABLE "ChatHistory"
  ADD COLUMN IF NOT EXISTS "InputTokens" integer,
  ADD COLUMN IF NOT EXISTS "OutputTokens" integer,
  ADD COLUMN IF NOT EXISTS "CachedTokens" integer;

-- Optional: index for date-range cost queries. Cheap to add now;
-- pulling 30-day token totals via the dashboard would otherwise
-- require a full scan.
CREATE INDEX IF NOT EXISTS "ChatHistory_CreatedAt_input_tokens_idx"
  ON "ChatHistory" ("CreatedAt")
  WHERE "InputTokens" IS NOT NULL;
