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
  const res = await fetch(url, { headers: headers() })
  if (!res.ok) throw new Error(`NocoDB list ${res.status}: ${await res.text()}`)
  return res.json() as ReturnType<typeof listRecords<T>>
}

export async function createRecord<T = unknown>(
  tableId: string,
  record: Record<string, unknown>,
): Promise<T> {
  const url = `${base()}/api/v2/tables/${tableId}/records`
  const res = await fetch(url, {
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
  const res = await fetch(url, {
    method: 'PATCH',
    headers: headers(),
    body: JSON.stringify({ Id: id, ...patch }),
  })
  if (!res.ok) throw new Error(`NocoDB update ${res.status}: ${await res.text()}`)
  return res.json() as Promise<T>
}

export async function deleteRecord(tableId: string, id: number): Promise<void> {
  const url = `${base()}/api/v2/tables/${tableId}/records`
  const res = await fetch(url, {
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
}
