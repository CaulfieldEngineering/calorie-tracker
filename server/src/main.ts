/**
 * The calorie tracker's home server: the app (dist/), its /api routes and its photos, from one SQLite store.
 *   npm run build:home && node server/dist/server.mjs
 * It listens on this computer only; a private network puts it in front of the phone with HTTPS (docs/home-server.md).
 * What is private to one house is read from a config file outside the repository (CAL_CONFIG):
 *   { "port", "dataDir", "secretFile", "hosts": [names it may be called by], "logins": [network logins that may pair],
 *     "claudeEnvModule": a module with claudeEnv(env), "backupDir": where the nightly copy goes }
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface Config { port?: number; dataDir?: string; secretFile?: string; hosts?: string[]; logins?: string[]; claudeEnvModule?: string; backupDir?: string }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CONFIG_FILE = process.env.CAL_CONFIG || path.join(homedir(), '.held', 'calorie', 'home.json')
const config: Config = fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) : {}
const PORT = Number(process.env.CAL_PORT || config.port || 4496)
process.env.CAL_DATA_DIR ||= config.dataDir || path.join(ROOT, 'data')
fs.mkdirSync(process.env.CAL_DATA_DIR, { recursive: true })
if (!process.env.DEVICE_KEY_SECRET) {
  const f = process.env.CAL_SECRET || config.secretFile || path.join(process.env.CAL_DATA_DIR, 'device-secret.txt')
  if (!fs.existsSync(f)) fs.writeFileSync(f, randomBytes(32).toString('hex'), { mode: 0o600 })
  process.env.DEVICE_KEY_SECRET = fs.readFileSync(f, 'utf8').trim()
}
process.env.API_AUTH_ENFORCE ??= '1'
process.env.API_ENROLL_OPEN ??= '1' // only the private network reaches this server; `logins` narrows it further

const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`)
// The store reads its folder when it loads, so the routes come in after the lines above.
const { db, fileAllowed, filePath, NotFound } = await import('./store.ts')
const { withKey, KEY_RE } = await import('./requests.ts')
const { routes } = await import('./routes.ts')
const { backup } = await import('./backup.ts')
if (config.claudeEnvModule) {
  const { claudeEnv } = await import('./model.ts')
  claudeEnv((await import(pathToFileURL(config.claudeEnvModule).href)).claudeEnv)
}

const APP_ORIGIN = 'capacitor://localhost'
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, ...(config.hosts ?? [])])
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.heic': 'image/heic', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' }

function match(p: string) {
  const b = p.split('/')
  for (const [pattern, handler, extra] of routes) {
    const a = pattern.split('/')
    if (a.length !== b.length) continue
    const params: Record<string, string> = { ...(extra ?? {}) }
    if (a.every((s, i) => (s.startsWith(':') ? ((params[s.slice(1)] = decodeURIComponent(b[i])), true) : s === b[i]))) return { handler, params }
  }
  return null
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((ok, no) => {
    const chunks: Buffer[] = []
    let n = 0
    req.on('data', (c: Buffer) => { n += c.length; if (n > 40e6) { no(new Error('the request is too large')); req.destroy() } else chunks.push(c) })
    req.on('end', () => ok(Buffer.concat(chunks)))
    req.on('error', no)
  })
}

interface Answer { status: number; type: string; body: string }
type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any

/** Runs a route and gives back its whole answer. A phone that hangs up does not stop the work. */
async function answer(req: http.IncomingMessage, url: URL, m: NonNullable<ReturnType<typeof match>>): Promise<Answer> {
  const out: Answer = { status: 200, type: 'application/json; charset=utf-8', body: '' }
  const raw = ['GET', 'HEAD'].includes(req.method ?? '') ? '' : (await readBody(req)).toString('utf8')
  let body: unknown
  if (raw) { try { body = JSON.parse(raw) } catch { return { ...out, status: 400, body: '{"error":"not JSON"}' } } }
  const r: Any = { method: req.method, url: req.url, headers: req.headers, query: { ...Object.fromEntries(url.searchParams), ...m.params }, body }
  const res: Any = {
    status: (c: number) => { out.status = c; return res },
    setHeader: (k: string, v: string) => { if (k.toLowerCase() === 'content-type') out.type = v; return res },
    json: (o: unknown) => { out.body = JSON.stringify(o); return res },
    end: (d?: string) => { out.body += d ?? ''; return res },
  }
  res.send = res.end
  try { await m.handler(r, res) } catch (e) {
    if (e instanceof NotFound) return { ...out, status: 404, body: '{"error":"not found"}' }
    throw e
  }
  if (out.status === 500 && / not found"/.test(out.body)) out.status = 404
  return out
}

const running = new Map<string, Promise<Answer>>()
/** A change with a key is done once: its answer is kept and given again (requests.ts). */
async function once(key: string, run: () => Promise<Answer>): Promise<Answer> {
  const had = db().prepare('SELECT status, type, body FROM done WHERE key = ?').get(key) as unknown as Answer | undefined
  if (had) return had
  let p = running.get(key)
  if (!p) {
    p = withKey(key, run).then((a) => {
      if (a.status < 500 && a.status !== 401) db().prepare('INSERT OR REPLACE INTO done (key,status,type,body,at) VALUES (?,?,?,?,?)').run(key, a.status, a.type, a.body, new Date().toISOString())
      return a
    }).finally(() => running.delete(key))
    running.set(key, p)
  }
  return p
}
const old = new Date(Date.now() - 60 * 864e5).toISOString()
db().prepare('DELETE FROM done WHERE at < ?').run(old)

const DIST = path.join(ROOT, 'dist')
function sendFile(res: http.ServerResponse, file: string, cache: string) {
  res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': fs.statSync(file).size, 'cache-control': cache })
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res)
}
const isFile = (f: string) => fs.existsSync(f) && fs.statSync(f).isFile()

/** Asked on this computer itself, not through the HTTPS address. */
const here = (req: http.IncomingMessage) => !req.headers['x-forwarded-for'] && /^(?:127\.0\.0\.1|localhost):/.test(req.headers.host ?? '')

http.createServer(async (req, res) => {
  const say = (status: number, error: string) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error })) }
  let p = ''
  try {
    if (!HOSTS.has(req.headers.host ?? '')) return say(421, 'not this server')
    const url = new URL(req.url ?? '/', 'http://x')
    p = url.pathname
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')
    if (req.headers.origin === APP_ORIGIN) {
      res.setHeader('access-control-allow-origin', APP_ORIGIN)
      res.setHeader('vary', 'origin')
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE', 'access-control-allow-headers': 'content-type,x-device-key,x-request-key', 'access-control-max-age': '86400' })
        return res.end()
      }
    }
    if (p === '/api/health') { db().prepare('SELECT 1').get(); res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}') }
    if (p.startsWith('/api/')) {
      const m = match(p)
      if (!m) return say(404, 'not found')
      const login = req.headers['tailscale-user-login']
      if (p === '/api/access' && req.method === 'POST' && config.logins?.length && !here(req) && !config.logins.includes(String(login))) return say(403, 'this login may not pair')
      const key = req.headers['x-request-key']
      const go = () => answer(req, url, m)
      const a = typeof key === 'string' && KEY_RE.test(key) && req.method !== 'GET' ? await once(key, go) : await go()
      res.writeHead(a.status, { 'content-type': a.type, 'cache-control': 'no-store' })
      return res.end(a.status === 204 ? undefined : a.body)
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return say(405, 'method not allowed')
    if (p.startsWith('/files/')) {
      const rel = decodeURIComponent(p.slice(7))
      if (!fileAllowed(rel, url.searchParams.get('k'))) return say(403, 'not allowed')
      const f = filePath(rel)
      return isFile(f) ? sendFile(res, f, 'private, max-age=604800') : say(404, 'not found')
    }
    let f = path.join(DIST, path.normalize(decodeURIComponent(p)))
    if (!f.startsWith(DIST + path.sep) || !isFile(f)) {
      if (path.extname(p)) return say(404, 'not found')
      f = path.join(DIST, 'index.html')
    }
    return sendFile(res, f, path.relative(DIST, f).startsWith(`assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache')
  } catch (e) {
    log(`error ${req.method} ${p}: ${e instanceof Error ? e.message : e}`)
    if (!res.headersSent) say(500, 'something went wrong on the server')
    else res.end()
  }
}).listen(PORT, '127.0.0.1', () => log(`on http://127.0.0.1:${PORT}`))

if (config.backupDir) {
  const nightly = () => { try { const to = backup(db(), process.env.CAL_DATA_DIR!, config.backupDir!); if (to) log(`copied to ${to}`) } catch (e) { log(`the nightly copy failed: ${e instanceof Error ? e.message : e}`) } }
  setTimeout(nightly, 5_000)
  setInterval(nightly, 900_000)
}
