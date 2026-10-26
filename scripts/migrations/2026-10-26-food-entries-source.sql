-- FoodEntries."Source" — who created the row.
--
-- NULL  = the app (Joe, through the in-app assistant) — every legacy row.
-- 'claude' = a Claude agent writing through the token-gated agent mode on
--            /api/entries (docs/claude-access.md). Agents may only edit or
--            delete rows carrying this marker unless Joe asks.
--
-- Nullable and additive: the app never reads it, and the agent path
-- degrades gracefully (logs without the marker) until this is applied.
-- Idempotent.

ALTER TABLE "FoodEntries" ADD COLUMN IF NOT EXISTS "Source" text;

-- Make PostgREST see the new column immediately.
NOTIFY pgrst, 'reload schema';
