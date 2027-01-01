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

## What to know first
- `README.md` says what the parts are; `docs/home-server.md` how it runs; `docs/iphone-app.md` how a new version reaches the phone.
- This repository is public: no private address, name, quote or health value in code, comments, tests or commits.
- `npm test`, `npx tsc -b` and `node test/screens.mjs` before a push. `tsc -b` covers the server too.
- Every change from the page goes through `src/lib/outbox.ts` with a request key. Apple Health is written only from rows the server has given back.
- A target is only ever what was set. Nothing is guessed when there is none.
