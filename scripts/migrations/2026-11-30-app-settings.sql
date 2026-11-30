-- Proper home for targets and profile (api/_lib/settings-route.ts keeps them in one DevNotes row until this runs).
-- Run once in the Supabase SQL editor, then point settings-route.ts at "AppSettings".
create table if not exists "AppSettings" (
  "Id" bigserial primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  "Data" jsonb not null default (chr(123) || chr(125))::jsonb,
  "UpdatedAt" timestamptz not null default now()
);
alter table "AppSettings" enable row level security;
create policy owner_only on "AppSettings" using (user_id = auth.uid()) with check (user_id = auth.uid());
