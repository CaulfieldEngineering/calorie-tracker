/**
 * The assistant's model calls on the mini PC (2026-11-30, Joe: "set it up to use HQ
 * instead of OpenRouter credits"). Same surface as openrouter.ts (callOpenRouter,
 * callOpenRouterStream), bundled in its place by server/build.mjs: each call runs
 * the local Claude CLI (`claude -p`, Joe's own sign-in, no API key) on Sonnet, or
 * Haiku for the short summaries. No OpenRouter key or request is involved.
 *
 * Tools: the chat loop speaks the OpenAI tool-call format. The tool list goes into
 * the prompt, and the model answers either in plain text or with one JSON object
 * {"tool_calls":[{"name":...,"arguments":{...}}]}, which is turned back into
 * tool_calls here. Photos are written to a temp folder and read with the Read tool.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ORChatRequest, ORChatResponse, ORMessage, ORStreamChunk } from './openrouter.js'

export type { ORMessage, ORChatRequest, ORChatResponse, ORStreamChunk, ORUsage, ORStreamDelta, CacheControl } from './openrouter.js'

const CLAUDE_BIN = process.env.CLAUDE_BIN || 'C:/Users/<you>/.local/bin/claude.exe'
const WORK = join(tmpdir(), 'calorie-tracker-llm')
mkdirSync(WORK, { recursive: true })

function textOf(c: ORMessage['content']): string {
  if (typeof c === 'string') return c
  if (!Array.isArray(c)) return ''
  return c.map((p) => (p.type === 'text' ? p.text : '')).join('\n')
}

interface Built {
  system: string
  prompt: string
  hasImages: boolean
  dir: string
}

function build(req: ORChatRequest): Built {
  const dir = mkdtempSync(join(WORK, 'r-'))
  let hasImages = false
  let n = 0
  const sys: string[] = []
  const lines: string[] = []
  for (const m of req.messages) {
    if (m.role === 'system') {
      sys.push(textOf(m.content))
      continue
    }
    let body = textOf(m.content)
    if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (p.type !== 'image_url') continue
        const mm = p.image_url.url.match(/^data:image\/([a-z0-9+]+);base64,(.+)$/i)
        if (mm) {
          const file = join(dir, `photo-${++n}.${mm[1].split('+')[0]}`)
          writeFileSync(file, Buffer.from(mm[2], 'base64'))
          hasImages = true
          body += `\n[photo attached: ${file} (open it with the Read tool)]`
        } else body += '\n[photo attached but not readable]'
      }
    }
    if (m.role === 'user') lines.push(`USER:\n${body}`)
    else if (m.role === 'assistant') {
      let t = `ASSISTANT:\n${body}`
      if (m.tool_calls?.length) {
        t += `\n(called tools: ${JSON.stringify(m.tool_calls.map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments })))})`
      }
      lines.push(t)
    } else if (m.role === 'tool') lines.push(`TOOL RESULT (${m.tool_call_id ?? ''}):\n${body}`)
  }
  let system = sys.join('\n\n')
  const useTools = Array.isArray(req.tools) && req.tools.length > 0 && req.tool_choice !== 'none'
  if (useTools) {
    const defs = (req.tools as Array<{ function?: { name: string; description?: string; parameters?: unknown } }>)
      .map((t) => t.function)
      .filter(Boolean)
      .map((f) => `- ${f!.name}: ${f!.description ?? ''}\n  parameters: ${JSON.stringify(f!.parameters ?? {})}`)
      .join('\n')
    system +=
      `\n\n# Tools\nYou can call these tools:\n${defs}\n\n` +
      'To call tools, reply with ONLY one JSON object and nothing else: {"tool_calls":[{"name":"<tool>","arguments":{...}}]}. ' +
      'Several calls may go in one array. After the tool results come back you continue. ' +
      'When you need no tool, reply in plain text for the user. Never mix plain text with a tool_calls object.'
  }
  const prompt = `${lines.join('\n\n')}\n\nASSISTANT:`
  return { system, prompt, hasImages, dir }
}

function run(req: ORChatRequest, signal?: AbortSignal): Promise<{ text: string; usage: { in: number; out: number } }> {
  const b = build(req)
  const sysFile = join(b.dir, 'system.txt')
  writeFileSync(sysFile, b.system || 'You are a helpful assistant.')
  const model = /haiku/i.test(String(req.model)) ? 'haiku' : 'sonnet'
  const args = [
    '-p', '--model', model, '--system-prompt-file', sysFile, '--output-format', 'text', '--no-session-persistence',
    '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--tools', b.hasImages ? 'Read' : '',
  ]
  if (b.hasImages) args.push('--allowedTools', 'Read', '--add-dir', b.dir)
  return new Promise((resolve, reject) => {
    const child = spawn(CLAUDE_BIN, args, { cwd: b.dir, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    let err = ''
    const done = () => { try { rmSync(b.dir, { recursive: true, force: true }) } catch { /* temp */ } }
    const kill = () => child.kill()
    signal?.addEventListener('abort', kill, { once: true })
    const timer = setTimeout(kill, 180_000)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', (e) => { clearTimeout(timer); done(); reject(e) })
    child.on('close', (code) => {
      clearTimeout(timer)
      done()
      if (signal?.aborted) return reject(new Error('aborted'))
      if (code !== 0 || !out.trim()) return reject(new Error(`HQ model call failed (exit ${code}): ${err.slice(0, 300)}`))
      resolve({ text: out.trim(), usage: { in: Math.ceil((b.system.length + b.prompt.length) / 4), out: Math.ceil(out.length / 4) } })
    })
    child.stdin.end(b.prompt)
  })
}

function parseToolCalls(text: string): Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> | null {
  let t = text.trim()
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)```$/)
  if (fence) t = fence[1].trim()
  if (!t.startsWith('{') || !t.includes('tool_calls')) return null
  try {
    const j = JSON.parse(t) as { tool_calls?: Array<{ name?: string; arguments?: unknown }> }
    if (!Array.isArray(j.tool_calls) || !j.tool_calls.length) return null
    return j.tool_calls
      .filter((c) => typeof c.name === 'string')
      .map((c, i) => ({
        id: `call_${Date.now().toString(36)}${i}`,
        type: 'function' as const,
        function: { name: c.name as string, arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}) },
      }))
  } catch {
    return null
  }
}

export async function callOpenRouter(req: ORChatRequest): Promise<ORChatResponse> {
  const { text, usage } = await run(req)
  const calls = req.tools ? parseToolCalls(text) : null
  return {
    id: `hq-${Date.now()}`,
    model: 'claude',
    choices: [{
      index: 0,
      message: calls ? { role: 'assistant', content: null, tool_calls: calls } : { role: 'assistant', content: text },
      finish_reason: calls ? 'tool_calls' : 'stop',
    }],
    usage: { prompt_tokens: usage.in, completion_tokens: usage.out, total_tokens: usage.in + usage.out },
  }
}

export async function callOpenRouterStream(req: ORChatRequest, options: { signal?: AbortSignal } = {}): Promise<AsyncIterable<ORStreamChunk>> {
  const { text, usage } = await run(req, options.signal)
  const calls = req.tools ? parseToolCalls(text) : null
  async function* gen(): AsyncGenerator<ORStreamChunk> {
    if (calls) {
      yield {
        choices: [{
          index: 0,
          delta: { tool_calls: calls.map((c, index) => ({ index, id: c.id, type: 'function' as const, function: c.function })) },
          finish_reason: null,
        }],
      }
      yield { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }
    } else {
      // Paced a little so the app's text appears progressively.
      for (let i = 0; i < text.length; i += 40) {
        yield { choices: [{ index: 0, delta: { content: text.slice(i, i + 40) }, finish_reason: null }] }
      }
      yield { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
    }
    yield { choices: [], usage: { prompt_tokens: usage.in, completion_tokens: usage.out, total_tokens: usage.in + usage.out } }
  }
  return gen()
}
