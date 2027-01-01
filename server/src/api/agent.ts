import { createHash, timingSafeEqual } from 'node:crypto'
import { normalizeArgs, saveEntryFieldErrors } from './fields.ts'

/**
 * Claude agent access to the food log (2026-10-26, see docs/claude-access.md).
 *
 * Agents on the user's mini PC (and the Sunday meal-planning session) read and
 * write the SAME FoodEntries rows the app shows, through the SAME routes
 * (/api/entries, /api/entries/:id). A request opts into "agent mode" by
 * sending `x-agent-token: <token>`; without that header the routes behave
 * exactly as before, so the web app and the iOS app need nothing new.
 *
 * Why a custom header and not `Authorization: Bearer`: getAuthHeadersFromRequest
 * treats any Bearer header as a Supabase user JWT (Phase D dual mode), so a
 * Bearer agent token would be forwarded to PostgREST and rejected.
 *
 * Only the token's SHA-256 lives server-side. The token itself is in
 * C:\Users\<you>\.held\calorie\token.txt on the mini PC and nowhere else.
 * `CLAUDE_AGENT_TOKEN_SHA256` in Vercel env, when set, replaces the
 * committed hash (rotate by generating a new token and setting that var).
 */
const COMMITTED_TOKEN_SHA256 = 'a9ec775bdf2689e8042828ae1aae2da8f2eb8f9f11667f14ae3a0f4c8e5e7390'

/** Value stamped into FoodEntries.Source for rows an agent created. */
export const AGENT_SOURCE = 'claude'

/**
 * Second, schema-free marker: a citation every agent row carries. Citations
 * are the app's existing "where did these numbers come from" field (shown
 * only on chat cards, not in the Diary). It keeps the PATCH/DELETE guard
 * working even before the Source column migration is applied.
 */
export const AGENT_CITATION = { tier: 6, title: 'Added by Claude (agent)', source_type: 'claude-agent' }

/** Did an agent create this row? (Source column, or the citation marker.) */
export function isAgentRow(row: Record<string, unknown>): boolean {
  if (row.Source === AGENT_SOURCE) return true
  let c = row.Citations
  if (typeof c === 'string') {
    try {
      c = JSON.parse(c)
    } catch {
      return false
    }
  }
  return Array.isArray(c) && c.some((x) => x && typeof x === 'object' && (x as { source_type?: unknown }).source_type === 'claude-agent')
}

export type AgentAuth = 'none' | 'ok' | 'bad'

interface RequestLike {
  headers?: Record<string, string | string[] | undefined>
}

function sha256(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest()
}

/** 'none' = no agent header (normal app request); 'bad' = header present but wrong. */
export function agentAuth(req: RequestLike): AgentAuth {
  const raw = req.headers?.['x-agent-token']
  const token = (Array.isArray(raw) ? raw[0] : raw)?.trim()
  if (!token) return 'none'
  const expectedHex = (process.env.CLAUDE_AGENT_TOKEN_SHA256 || COMMITTED_TOKEN_SHA256).trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(expectedHex)) return 'bad'
  const expected = Buffer.from(expectedHex, 'hex')
  return timingSafeEqual(sha256(token), expected) ? 'ok' : 'bad'
}

/**
 * Turn an agent's snake_case body into FoodEntries columns, using the chat
 * tool's own normalizer (same field map, same escape cleanup, same UTC
 * DateTime normalization) so agent rows are indistinguishable in shape from
 * rows the in-app assistant logs. Returns `{ errors }` when invalid.
 *
 * Body: { title?, description?, meal, calories, protein_g, carbs_g, fat_g,
 *         datetime (ISO with offset, required), ai_confidence?, citations? }
 */
export function buildAgentCreate(
  body: Record<string, unknown>,
): { fields: Record<string, unknown>; errors?: undefined } | { errors: string[]; fields?: undefined } {
  const errors = saveEntryFieldErrors(body)
  const dt = body.datetime
  if (typeof dt !== 'string' || !/(Z|[+-]\d{2}:?\d{2})$/.test(dt.trim())) {
    // Require an explicit offset: the server has no client clock to borrow
    // one from, and a naive time would be stored as UTC (4-5h off).
    errors.push('datetime (ISO with offset, e.g. 2026-10-27T12:30:00-04:00)')
  }
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  const desc = typeof body.description === 'string' ? body.description.trim() : ''
  if (!title && !desc) errors.push('title or description')
  if (errors.length) return { errors }

  const args: Record<string, unknown> = {
    ...body,
    // Same description convention the chat assistant follows: bold the dish.
    description: desc || `**${title}**`,
    ai_confidence: ['low', 'medium', 'high'].includes(body.ai_confidence as string)
      ? body.ai_confidence
      : 'medium',
    citations: [...(Array.isArray(body.citations) ? body.citations : []), AGENT_CITATION],
  }
  if (title) args.title = title
  const fields = normalizeArgs(args, undefined, false)
  fields.Source = AGENT_SOURCE
  // Photos already uploaded through /api/upload-images (attachment metadata).
  if (Array.isArray(body.photos) && body.photos.length) fields.Photos = body.photos
  return { fields }
}

/** Snake_case patch → columns. Never lets a caller rewrite Source or Id. */
export function buildAgentPatch(
  body: Record<string, unknown>,
): { fields: Record<string, unknown>; errors?: undefined } | { errors: string[]; fields?: undefined } {
  const errors: string[] = []
  if (body.meal !== undefined && !['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Drink'].includes(body.meal as string)) {
    errors.push('meal')
  }
  for (const f of ['calories', 'protein_g', 'carbs_g', 'fat_g'] as const) {
    const v = body[f]
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) errors.push(f)
  }
  if (body.datetime !== undefined) {
    const dt = body.datetime
    if (typeof dt !== 'string' || !/(Z|[+-]\d{2}:?\d{2})$/.test(dt.trim())) errors.push('datetime (ISO with offset)')
  }
  if (errors.length) return { errors }
  // Citations are not patchable: replacing them would drop the agent marker.
  const { citations: _c, ...rest } = body
  void _c
  const fields = normalizeArgs(rest, undefined, false)
  if (Array.isArray((rest as { photos?: unknown }).photos)) fields.Photos = (rest as { photos: unknown[] }).photos
  if (Object.keys(fields).length === 0) return { errors: ['nothing to update'] }
  return { fields }
}

/** True when PostgREST rejected a write because the Source column doesn't exist yet. */
export function isMissingSourceColumn(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /PGRST204|column/i.test(msg) && /Source/.test(msg)
}
