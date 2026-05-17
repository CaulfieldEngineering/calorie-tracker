function env(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} not configured`)
  return v
}

function base() {
  return env('NOCODB_BASE_URL').replace(/\/$/, '')
}

function headers() {
  return {
    'xc-token': env('NOCODB_API_TOKEN'),
    'content-type': 'application/json',
  }
}

/**
 * fetch wrapper with retry-and-backoff for transient NocoDB failures.
 *
 * NocoDB Cloud's free-tier ThrottlerException (429) is the dominant flake
 * mode in normal use — bursts of dashboard navigation easily clear the
 * per-second limit, and the previous single 200ms retry was almost
 * useless against it (devnote #64). Cold starts and the original "Load
 * failed" symptom (#25) are still covered.
 *
 * Strategy: up to MAX_ATTEMPTS, exponential backoff with jitter. Sleep
 * grows ~500ms → ~1.0s → ~2.0s with ±25% jitter so concurrent retriers
 * don't synchronise.
 */
const NOCODB_TRANSIENT = new Set([408, 425, 429, 500, 502, 503, 504])
// Bumped from 4 → 6 attempts (devnote #77) to absorb 429 bursts from
// AI multi-write turns (e.g. four save_food_entry calls in one round).
// Worst-case sleep ladder: 500ms → 1s → 2s → 4s → 8s (with ±25%
// jitter), so a slow upstream costs ~15s of latency before surfacing
// the error. Acceptable trade for not bouncing 50% of bulk writes.
const MAX_ATTEMPTS = 6
const BASE_DELAY_MS = 500

function backoffDelay(attempt: number): number {
  // attempt is 1-based for the FIRST retry. Jitter is ±25% of the base.
  const base = BASE_DELAY_MS * Math.pow(2, attempt - 1)
  const jitter = base * 0.5 * (Math.random() - 0.5) * 2 // ±25%
  return Math.max(50, Math.round(base + jitter))
}

async function nocoFetch(url: string, init: RequestInit): Promise<Response> {
  let lastErr: unknown
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, init)
      if (!res.ok && NOCODB_TRANSIENT.has(res.status) && attempt < MAX_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, backoffDelay(attempt)))
        continue
      }
      return res
    } catch (err) {
      lastErr = err
      if (attempt < MAX_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, backoffDelay(attempt)))
        continue
      }
      throw err
    }
  }
  // Loop always returns or throws above — this is a TS-narrowing tail.
  throw lastErr instanceof Error ? lastErr : new Error('nocoFetch: exhausted retries')
}

export interface NocoListParams {
  where?: string
  sort?: string
  limit?: number
  offset?: number
}

export async function listRecords<T = unknown>(
  tableId: string,
  params: NocoListParams = {},
): Promise<{
  list: T[]
  pageInfo: { totalRows: number; page: number; pageSize: number; isFirstPage: boolean; isLastPage: boolean }
}> {
  const search = new URLSearchParams()
  if (params.where) search.set('where', params.where)
  if (params.sort) search.set('sort', params.sort)
  if (params.limit) search.set('limit', String(params.limit))
  if (params.offset) search.set('offset', String(params.offset))
  const url = `${base()}/api/v2/tables/${tableId}/records?${search}`
  const res = await nocoFetch(url, { headers: headers() })
  if (!res.ok) throw new Error(`NocoDB list ${res.status}: ${await res.text()}`)
  return res.json() as ReturnType<typeof listRecords<T>>
}

export async function createRecord<T = unknown>(
  tableId: string,
  record: Record<string, unknown>,
): Promise<T> {
  const url = `${base()}/api/v2/tables/${tableId}/records`
  const res = await nocoFetch(url, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(record),
  })
  if (!res.ok) throw new Error(`NocoDB create ${res.status}: ${await res.text()}`)
  return res.json() as Promise<T>
}

export async function updateRecord<T = unknown>(
  tableId: string,
  id: number,
  patch: Record<string, unknown>,
): Promise<T> {
  const url = `${base()}/api/v2/tables/${tableId}/records`
  const res = await nocoFetch(url, {
    method: 'PATCH',
    headers: headers(),
    body: JSON.stringify({ Id: id, ...patch }),
  })
  if (!res.ok) throw new Error(`NocoDB update ${res.status}: ${await res.text()}`)
  return res.json() as Promise<T>
}

export async function deleteRecord(tableId: string, id: number): Promise<void> {
  const url = `${base()}/api/v2/tables/${tableId}/records`
  const res = await nocoFetch(url, {
    method: 'DELETE',
    headers: headers(),
    body: JSON.stringify({ Id: id }),
  })
  if (!res.ok) throw new Error(`NocoDB delete ${res.status}: ${await res.text()}`)
}

export const tableIds = {
  foodEntries: () => env('NOCODB_TABLEID_FOODENTRIES'),
  chatHistory: () => env('NOCODB_TABLEID_CHATHISTORY'),
  devNotes: () => env('NOCODB_TABLEID_DEVNOTES'),
  meals: () => env('NOCODB_TABLEID_MEALS'),
}

/** NocoDB attachment metadata — exactly what comes back from the upload endpoint
 *  and what the Attachment column expects on write. The NocoDB read response
 *  also fills in fresh `signedUrl` (and `thumbnails.*`) on every fetch. */
export interface NocoAttachmentMeta {
  url?: string
  signedUrl?: string
  title?: string
  mimetype?: string
  size?: number
  width?: number
  height?: number
  id?: string
  thumbnails?: Record<string, { signedUrl?: string; url?: string }>
  path?: string
}

/**
 * Upload a data URL to NocoDB storage and return the attachment metadata.
 * Store the metadata in an Attachment column on a row so NocoDB regenerates
 * a fresh `signedUrl` on every read (the unsigned `url` field is private S3
 * and returns 403 on direct GET).
 */
export async function uploadDataUrl(
  dataUrl: string,
  storagePath = 'chat-attachments',
): Promise<NocoAttachmentMeta> {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/)
  if (!match) throw new Error('not a data URL')
  const [, mimetype, base64] = match
  const buffer = Buffer.from(base64, 'base64')
  const ext = mimetype.split('/')[1]?.split('+')[0] || 'bin'
  const filename = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`

  const form = new FormData()
  form.append('file', new Blob([buffer], { type: mimetype }), filename)

  const url = `${base()}/api/v2/storage/upload?path=${encodeURIComponent(storagePath)}`
  const res = await nocoFetch(url, {
    method: 'POST',
    headers: { 'xc-token': env('NOCODB_API_TOKEN') },
    body: form,
  })
  if (!res.ok) {
    throw new Error(`NocoDB upload ${res.status}: ${await res.text()}`)
  }
  const json = (await res.json()) as NocoAttachmentMeta[]
  const first = Array.isArray(json) ? json[0] : (json as unknown as NocoAttachmentMeta)
  if (!first) throw new Error('NocoDB upload returned no result')
  return first
}
