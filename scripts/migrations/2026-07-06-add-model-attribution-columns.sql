-- Token-audit-v2 — model/cost attribution columns for ChatHistory.
--
-- The audit could not attribute a single row's cost to a model: the
-- router's choice (tier + OpenRouter model id) lived only in the SSE
-- final event and the server log, so the monthly-cost estimate carried
-- a 3x uncertainty band ($8-$24). These columns collapse it:
--
--   ModelUsed            OpenRouter model id, e.g. "anthropic/claude-haiku-4.5"
--   ModelTier            router tier, e.g. "tier1_chat" (assistant rows only)
--   CacheCreationTokens  Anthropic cache-WRITE count for the call. Without
--                        this, a cold cache-write round is indistinguishable
--                        from a cache miss (both show CachedTokens=0), which
--                        skewed the audit's round-1 analysis.
--
-- Columns are nullable: legacy rows stay NULL; api/chat.ts detects
-- missing columns at runtime and degrades gracefully (same #190
-- mechanism as the token columns), so this can be applied any time.
--
-- HOW TO RUN: paste into Supabase Dashboard → SQL Editor → Run.
-- Idempotent: IF NOT EXISTS guards make re-running a no-op.
-- After running, restart the Vercel function (or wait for a cold
-- start) so the attributionColumnsAvailable flag resets to true.

ALTER TABLE "ChatHistory"
  ADD COLUMN IF NOT EXISTS "ModelUsed" text,
  ADD COLUMN IF NOT EXISTS "ModelTier" text,
  ADD COLUMN IF NOT EXISTS "CacheCreationTokens" integer;
