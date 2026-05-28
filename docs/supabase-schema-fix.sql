-- #112 schema fixup. Joe — paste this into the Supabase SQL Editor
-- and run, then tell me. Adjusts Meals and ChatHistory to match the
-- actual NocoDB snapshot columns. FoodEntries + DevNotes are
-- already correct.

-- ─── Meals: NocoDB had Calories/Protein/Carbs/Fat (not kcal/p/c/f)
--    and a Photos attachment column we missed. Drop and recreate
--    cleanly; the Meals table only has 1 row right now so reimport
--    is trivial.
drop table if exists "Meals" cascade;
create table "Meals" (
  "Id"           bigserial primary key,
  "Title"        text,
  "Description"  text,
  "Calories"     numeric,
  "Protein"      numeric,
  "Carbs"        numeric,
  "Fat"          numeric,
  "Photos"       jsonb,
  "Tags"         text,
  "UsageCount"   integer default 0,
  "CreatedAt"    timestamptz default now(),
  "UpdatedAt"    timestamptz default now()
);

-- ─── ChatHistory: add UpdatedAt and the stray "created" column
--    the NocoDB export includes. ChatHistory hasn't imported yet
--    so we can just drop and recreate.
drop table if exists "ChatHistory" cascade;
create table "ChatHistory" (
  "Id"           bigserial primary key,
  "Role"         text,
  "Content"      text,
  "Attachments"  jsonb,
  "ToolCalls"    text,
  "ToolCallId"   text,
  "CreatedAt"    timestamptz default now(),
  "UpdatedAt"    timestamptz,
  "created"      text
);
create index chat_history_id_idx on "ChatHistory" ("Id");
create index chat_history_created_idx on "ChatHistory" ("CreatedAt" desc);
