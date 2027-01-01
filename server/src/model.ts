/**
 * One question to Claude through the computer's own Claude Code program and its sign-in: no API key, no other service.
 * It gets no tools, no settings and no memory; a photo goes in as an image. With `web` it may search the web.
 * Calls run one at a time, and each one's use (never its words) is kept in the store's `model_use` table.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { db } from './store.ts'

export interface Photo { mime: string; base64: string }
export interface Ask { system: string; prompt: string; photos: Photo[]; web?: boolean }
type EnvOf = (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv

const BIN = process.env.CLAUDE_BIN || join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude')
let envOf: EnvOf = (e) => e
/** The sign-in for unattended jobs, when the computer has one (config `claudeEnvModule`). */
export const claudeEnv = (f: EnvOf) => { envOf = f }

let line: Promise<unknown> = Promise.resolve()
export function askModel(a: Ask): Promise<string> {
  const run = line.then(() => call(a))
  line = run.catch(() => undefined)
  return run
}

function call(a: Ask): Promise<string> {
  const root = join(tmpdir(), 'calorie-home')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'ask-'))
  const sys = join(dir, 'system.txt')
  writeFileSync(sys, a.system)
  const model = a.photos.length || a.web ? process.env.CAL_MODEL_PHOTO || 'sonnet' : process.env.CAL_MODEL_TEXT || 'haiku'
  const args = ['-p', '--model', model, '--system-prompt-file', sys, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--tools', a.web ? 'WebSearch' : '']
  if (a.web) args.push('--allowedTools', 'WebSearch')
  else args.push('--effort', 'low')
  const content = [
    ...a.photos.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.mime, data: p.base64 } })),
    { type: 'text', text: a.prompt },
  ]
  const started = Date.now()
  return new Promise<string>((resolve, reject) => {
    const child = spawn(BIN, args, { cwd: dir, env: envOf({ ...process.env }), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    const timer = setTimeout(() => child.kill(), a.web ? 170_000 : 90_000)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.resume()
    child.stdin.on('error', () => undefined)
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code) => {
      clearTimeout(timer)
      let r: { result?: string; is_error?: boolean; subtype?: string; total_cost_usd?: number; usage?: Record<string, number> } | null = null
      for (const l of out.split('\n')) {
        if (!l.includes('"type":"result"')) continue
        try { r = JSON.parse(l) } catch { /* a cut line */ }
      }
      const u = r?.usage ?? {}
      db().prepare('INSERT INTO model_use (at,model,tokens_in,tokens_out,cost,ms,photo) VALUES (?,?,?,?,?,?,?)').run(
        new Date().toISOString(), model, (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), u.output_tokens ?? 0,
        r?.total_cost_usd ?? 0, Date.now() - started, a.photos.length)
      if (r && !r.is_error && typeof r.result === 'string') resolve(r.result)
      else reject(new Error(`the model call ended with ${r?.subtype ?? `exit ${code}`}`))
    })
    child.stdin.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`)
  }).finally(() => { rmSync(dir, { recursive: true, force: true }) })
}
