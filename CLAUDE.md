# Calorie Tracker — agent instructions

This repo is worked on by **two AI agents concurrently** (Claude Code in the IDE +
Claude Dispatch). To stay coordinated:

## Design Journal — read + write it
**`DESIGN_JOURNAL.md`** is the shared cross-agent work log.

- **Before** starting substantial work, read its **In flight** table and the latest
  **Log** entries so you don't collide with or undo the other agent.
- **After** any meaningful edit (a commit, a shipped change, a branch push), append a
  **Log** entry — newest first — with a real **date + time** (run `date`, don't
  guess) using the format documented at the top of that file. Update the **In flight**
  table when you start and clear your row when you stop.

Keep entries tight: *what / why / files / status / coordination*. The journal is the
"why & who", git is the "what".

## Load-bearing gotchas (see `memory/` for the full set)
- **`api/` is NOT typechecked** by `tsc -b` — an undefined-var/scope error there
  reaches prod (it caused the #204 outage: every chat turn ReferenceError-crashed).
  Run a standalone `tsc --noEmit` over the `api/` files before shipping anything under
  `api/`.
- **Supabase auth is off in prod** (single-user service_role). Apply the storage RLS
  migration *before* enabling JWT auth or photos 403. Signed URLs expire ~2h.
- **Chat model selection is an autonomous router** (provider-mixed
  Gemini Flash / Sonnet / Opus), not a single default — work within it.
