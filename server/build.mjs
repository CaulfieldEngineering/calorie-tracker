// Bundles the api/ route handlers for the local server, with the Supabase adapter
// swapped for the local SQLite store (api/_lib/local-db.ts). Output: server/dist/.
import { build } from 'esbuild'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const entries = [
  'chat-event', 'chat', 'upload-images', 'chathistory/index', 'devnotes/index', 'devnotes/[id]',
  'devnotes/changelog', 'entries/index', 'entries/[id]', 'meals/index', 'meals/[id]',
].map((e) => join(root, 'api', `${e}.ts`))

const swap = {
  name: 'local-store',
  setup(b) {
    b.onResolve({ filter: /(^|\/)supabase\.js$/ }, () => ({ path: join(root, 'api/_lib/local-db.ts') }))
    // The assistant's model calls go through the local Claude CLI (HQ), never OpenRouter.
    b.onResolve({ filter: /(^|\/)openrouter\.js$/ }, (a) => (a.importer.endsWith('hq-llm.ts') ? null : { path: join(root, 'api/_lib/hq-llm.ts') }))
  },
}

await build({
  entryPoints: entries,
  outdir: join(root, 'server/dist'),
  outbase: join(root, 'api'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['node:*'],
  plugins: [swap],
  logLevel: 'info',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
})
