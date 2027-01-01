# The home server

`server/dist/server.mjs`, built by `npm run build:home`. It listens on 127.0.0.1 only. A private network puts it in front of the phone with HTTPS (`tailscale serve --bg --https=4496 http://127.0.0.1:4496`); it is never opened to the internet.

## What is private stays outside the repository

`~/.held/calorie/home.json` (or `CAL_CONFIG`): `port`, `dataDir`, `secretFile`, `hosts` (the names it may be called by), `logins` (the network logins that may pair a phone), `claudeEnvModule`, `backupDir`.

## What is stored

`tracker.sqlite` (the tables of the hosted version under the same names and numbers, so nothing that kept an entry's number had to change) and `files/` (photos, given out only with a signed address). Times are stored in UTC.

## Running it

- `scripts/register-task.ps1` registers the Windows task: at logon, and asked again every five minutes.
- `scripts/restart.ps1` puts a new build into service. Ending the task alone leaves the server running.
- `GET /api/health` answers `{"ok":true}` when the store can be read. The log is `logs/service.log`; it never holds food or weight.

## The nightly copy, and the way back

After 3 AM the whole store goes to `<backupDir>/<day>/tracker.sqlite`, new photos to `<backupDir>/files`; thirty days are kept. To go back: stop the server, put `tracker.sqlite` and `files` in the data folder, delete `tracker.sqlite-wal` and `-shm`, start it.

## Who may ask

A phone asks once for a key of its own (`POST /api/access`) and sends it with everything after. A command line on the same computer uses the agent token. Each change carries a request key, so one sent twice is done once.

## Moving in from the hosted version

`scripts/export-old-home.mjs` saves every table and photo and counts them against the source; it only reads. `scripts/import-to-home.mjs --from <export> --data <folder>` fills an empty store, and with `--check` compares it row by row.
