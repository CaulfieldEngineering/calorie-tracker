// The calorie tracker on the mini PC (2026-11-30), replacing Vercel + Supabase.
//   http://127.0.0.1:4495  the app (dist/) and its /api routes, data in data/tracker.sqlite
//   put on the tailnet by: tailscale serve --bg --tcp 4495 tcp://127.0.0.1:4495  ->  http://<tailnet-ip>:4495
// Started by the scheduled task "Calorie Tracker" (scripts/register-task.ps1). Build the app and the routes first:
//   npm run build && node server/build.mjs
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.env.CAL_PORT || 4495)
const DATA = process.env.CAL_DATA_DIR || path.join(ROOT, 'data')
process.env.CAL_DATA_DIR = DATA
fs.mkdirSync(DATA, { recursive: true })

// Device keys are signed with a secret kept outside the repo, beside the CLI.
const SECRET_FILE = process.env.CAL_SECRET || 'C:/Users/<you>/.held/calorie/device-secret.txt'
if (!process.env.DEVICE_KEY_SECRET) {
  if (!fs.existsSync(SECRET_FILE)) {
    const { randomBytes } = await import('node:crypto')
    fs.writeFileSync(SECRET_FILE, randomBytes(32).toString('hex'))
  }
  process.env.DEVICE_KEY_SECRET = fs.readFileSync(SECRET_FILE, 'utf8').trim()
}
// Tailnet only: a new device may enroll itself (the old Vercel app needed a pairing code). Set to 0 to require codes.
process.env.API_ENROLL_OPEN ??= '1'
process.env.API_AUTH_ENFORCE ??= '1'

const log = (m) => console.log(`${new Date().toISOString()} ${m}`)
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.map': 'application/json' }

const routes = [
  ['/api/chat-event', 'chat-event'], ['/api/chat', 'chat'], ['/api/upload-images', 'upload-images'],
  ['/api/chathistory', 'chathistory/index'], ['/api/devnotes/changelog', 'devnotes/changelog'], ['/api/devnotes', 'devnotes/index'],
  ['/api/devnotes/:id', 'devnotes/[id]'], ['/api/entries', 'entries/index'], ['/api/entries/:id', 'entries/[id]'],
  ['/api/meals', 'meals/index'], ['/api/meals/:id', 'meals/[id]'], ['/api/access', 'entries/index', { __route: 'access' }],
]
function match(p) {
  for (const [pat, file, extra] of routes) {
    const a = pat.split('/')
    const b = p.split('/')
    if (a.length !== b.length) continue
    const params = { ...(extra || {}) }
    if (a.every((seg, i) => (seg.startsWith(':') ? ((params[seg.slice(1)] = decodeURIComponent(b[i])), true) : seg === b[i]))) return { file, params }
  }
  return null
}
const cache = new Map()
async function handlerFor(file) {
  if (!cache.has(file)) cache.set(file, (await import(pathToFileURL(path.join(ROOT, 'server/dist', `${file}.js`)).href)).default)
  return cache.get(file)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let n = 0
    req.on('data', (c) => {
      n += c.length
      if (n > 60e6) { reject(new Error('body too large')); req.destroy() } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function api(req, res, url, m) {
  const query = { ...Object.fromEntries(url.searchParams), ...m.params }
  let body
  if (!['GET', 'HEAD', 'DELETE'].includes(req.method)) {
    const text = (await readBody(req)).toString('utf8')
    try { body = text ? JSON.parse(text) : undefined } catch { body = text }
  }
  req.query = query
  req.body = body
  res.status = (c) => { res.statusCode = c; return res }
  res.json = (o) => { if (!res.headersSent) res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify(o)); return res }
  res.send = (d) => { res.end(typeof d === 'object' && !Buffer.isBuffer(d) ? JSON.stringify(d) : d); return res }
  await (await handlerFor(m.file))(req, res)
}

function sendFile(res, file, cc) {
  const ext = path.extname(file).toLowerCase()
  res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': cc })
  fs.createReadStream(file).pipe(res)
}

const DIST = path.join(ROOT, 'dist')
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x')
    const p = url.pathname
    const m = p.startsWith('/api/') ? match(p) : null
    if (m) return await api(req, res, url, m)
    if (p.startsWith('/api/')) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":"not found"}') }
    if (p.startsWith('/files/')) {
      const base = path.join(DATA, 'files')
      const f = path.join(base, path.normalize(decodeURIComponent(p.slice(7))))
      if (!f.startsWith(base) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end() }
      return sendFile(res, f, 'private, max-age=86400')
    }
    let f = path.join(DIST, path.normalize(decodeURIComponent(p)))
    if (!f.startsWith(DIST)) { res.writeHead(403); return res.end() }
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) f = path.join(DIST, 'index.html')
    const immutable = path.relative(DIST, f).startsWith('assets' + path.sep)
    return sendFile(res, f, immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
  } catch (e) {
    log(`error ${req.method} ${req.url}: ${e?.message || e}`)
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: String(e?.message || e) }))
  }
})
server.listen(PORT, '127.0.0.1', () => log(`Calorie tracker on http://127.0.0.1:${PORT} (data ${DATA})`))
