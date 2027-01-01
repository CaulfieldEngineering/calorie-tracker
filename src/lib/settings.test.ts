import { beforeEach, expect, it, vi } from 'vitest'

let server: Record<string, unknown> | null, puts: Record<string, unknown>[]
beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  puts = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const b = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined
    if (url.endsWith('/api/access')) return Response.json({ key: `${b!.deviceId as string}.k` })
    if (init?.method === 'PUT') { puts.push(b!); server = { ...server, ...b } }
    return Response.json({ settings: server })
  })
})

it('takes the target from the server and never sends one nobody set', async () => {
  server = { dailyKcal: 1500 }
  localStorage.setItem('calorie-tracker.settings.v1', JSON.stringify({ dailyKcal: 2200, dailyProteinG: 160 })) // an older app's guess
  const m = await import('./settings')
  await m.syncSettings()
  expect(m.loadSettings()).toMatchObject({ dailyKcal: 1500, dailyProteinG: null })
  expect(puts).toEqual([])
})

it('a weight saved before the first answer does not clear the target', async () => {
  server = { dailyKcal: 1500 }
  const m = await import('./settings')
  const first = m.syncSettings()
  m.saveSettings({ weightLb: 180 })
  await first
  await vi.waitFor(() => expect(puts).toEqual([{ weightLb: 180 }]))
  await m.syncSettings()
  expect(m.loadSettings()).toMatchObject({ dailyKcal: 1500, weightLb: 180 })
  expect(server).toEqual({ dailyKcal: 1500, weightLb: 180 })
})
