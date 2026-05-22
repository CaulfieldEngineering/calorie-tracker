-- Supabase Postgres schema for the Calorie Tracker (devnote #111).
--
-- Run this once in the Supabase SQL editor on a fresh project.
-- Table + column names match the existing NocoDB shape so we don't
-- have to refactor every consumer. Postgres conventionally uses
-- snake_case, but keeping PascalCase here minimises code churn for
-- the cutover; we can rename later if it ever matters.
--
-- Sequences are bigserial so existing NocoDB Ids (small ints) can
-- be imported verbatim. After the bulk import we'll run setval()
-- to bump each sequence past the highest imported Id so future
-- inserts don't collide.

-- ──────────────────────────────────────────────────────────────────
-- FoodEntries
-- ──────────────────────────────────────────────────────────────────
create table if not exists "FoodEntries" (
  "Id"             bigserial primary key,
  "Title"          text,
  "Description"    text,
  "Meal"           text,
  "Calories"       numeric,
  "Protein_g"      numeric,
  "Carbs_g"        numeric,
  "Fat_g"          numeric,
  "AI_Confidence"  text,
  "Photos"         jsonb,
  "Citations"      jsonb,
  "DateTime"       timestamptz,
  "CreatedAt"      timestamptz default now(),
  "UpdatedAt"      timestamptz default now()
);
create index if not exists food_entries_datetime_idx on "FoodEntries" ("DateTime" desc);

-- ──────────────────────────────────────────────────────────────────
-- ChatHistory
-- ──────────────────────────────────────────────────────────────────
create table if not exists "ChatHistory" (
  "Id"           bigserial primary key,
  "Role"         text,
  "Content"      text,
  "Attachments"  jsonb,
  "ToolCalls"    text,    -- stored as JSON string to match NocoDB shape
  "ToolCallId"   text,
  "CreatedAt"    timestamptz default now()
);
create index if not exists chat_history_id_idx on "ChatHistory" ("Id");
create index if not exists chat_history_created_idx on "ChatHistory" ("CreatedAt" desc);

-- ──────────────────────────────────────────────────────────────────
-- DevNotes
-- ──────────────────────────────────────────────────────────────────
create table if not exists "DevNotes" (
  "Id"           bigserial primary key,
  "Title"        text,
  "Description"  text,
  "Type"         text,
  "Severity"     text,
  "Status"       text,
  "Source"       text,
  "Page"         text,
  "UserAgent"    text,
  "Attachment"   jsonb,
  "Follow-Up"    text,
  "CreatedAt"    timestamptz default now(),
  "UpdatedAt"    timestamptz
);
create index if not exists dev_notes_status_idx on "DevNotes" ("Status");
create index if not exists dev_notes_created_idx on "DevNotes" ("CreatedAt" desc);

-- ──────────────────────────────────────────────────────────────────
-- Meals (saved templates)
-- ──────────────────────────────────────────────────────────────────
create table if not exists "Meals" (
  "Id"           bigserial primary key,
  "Title"        text,
  "Description"  text,
  "kcal"         numeric,
  "p"            numeric,
  "c"            numeric,
  "f"            numeric,
  "Tags"         text,
  "UsageCount"   integer default 0,
  "CreatedAt"    timestamptz default now(),
  "UpdatedAt"    timestamptz default now()
);
create index if not exists meals_usage_idx on "Meals" ("UsageCount" desc);

-- ──────────────────────────────────────────────────────────────────
-- Storage bucket for attachments (run after table create).
-- NocoDB stored attachments in its own storage; Supabase Storage
-- replaces it. Create the bucket and make it readable so signed
-- URLs work the same way the NocoDB attachment metadata flow did.
-- ──────────────────────────────────────────────────────────────────
-- In the Supabase dashboard:
--   1. Storage → New bucket → name: "attachments" → public read off
--   2. Policies: allow service-role full access (default for service-role key)

-- ──────────────────────────────────────────────────────────────────
-- Post-import: bump sequences past the highest imported Id so the
-- next insert doesn't collide. Run this AFTER scripts/import-supabase.mjs.
-- ──────────────────────────────────────────────────────────────────
-- select setval(pg_get_serial_sequence('"FoodEntries"', 'Id'), coalesce(max("Id"), 1)) from "FoodEntries";
-- select setval(pg_get_serial_sequence('"ChatHistory"', 'Id'), coalesce(max("Id"), 1)) from "ChatHistory";
-- select setval(pg_get_serial_sequence('"DevNotes"',    'Id'), coalesce(max("Id"), 1)) from "DevNotes";
-- select setval(pg_get_serial_sequence('"Meals"',       'Id'), coalesce(max("Id"), 1)) from "Meals";
