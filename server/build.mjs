// Bundles the home server into server/dist/server.mjs.
import { build } from 'esbuild'
await build({ entryPoints: ['server/src/main.ts'], outfile: 'server/dist/server.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node24', logLevel: 'warning' })
