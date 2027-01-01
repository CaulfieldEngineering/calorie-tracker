# Calorie Tracker

A food log that lives on one computer at home. You say or photograph what you ate, it is logged; the iPhone app works without a connection and writes calories, macros and water to Apple Health.

- **The app** (`src/`): chat, diary, saved meals, settings. The same page runs in a browser and inside the iPhone app (`ios/`).
- **The home server** (`server/`): one Node process with one SQLite file and a folder of photos. No outside database or host.
- **The chat**: a message with its calories, or the name of a saved meal, is logged by plain code. Anything else, and any photo, is one question to Claude through Claude Code on the same computer.

```
npm ci
npm run build:home    # the page and the server
npm start             # http://127.0.0.1:4496
npm test
PLAYWRIGHT=<playwright folder> node test/screens.mjs <folder for pictures>
```

[The home server](docs/home-server.md), [the iPhone app](docs/iphone-app.md), [the command line](docs/claude-access.md), [Apple Health](docs/APPLE_HEALTH_INTEGRATION.md). `docs/old/` is about the hosted version that ended in January 2027.
