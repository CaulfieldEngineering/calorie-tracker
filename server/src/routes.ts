/** Which handler answers which address. The handlers for entries, meals, weights and settings are in api/. */
import type { VercelRequest, VercelResponse } from '@vercel/node'
import entries from './api/entries.ts'
import entry from './api/entry.ts'
import meals from './api/meals.ts'
import meal from './api/meal.ts'
import upload from './api/upload-images.ts'
import { requireAccess } from './api/access.ts'
import { waterHandler } from './water.ts'
import { chatHandler } from './chat.ts'
import { listAllRecords } from './store.ts'

type Handler = (req: VercelRequest, res: VercelResponse) => unknown

/** GET /api/chathistory[?limit=N&before=Id]: oldest first; with a limit, the newest N before that row. */
const history: Handler = async (req, res) => {
  if (!requireAccess(req, res)) return
  const before = Number(req.query.before) || Infinity
  const limit = Number(req.query.limit) || 0
  const rows = (await listAllRecords<{ Id: number }>('ChatHistory', { sort: 'Id' })).list.filter((r) => r.Id < before)
  res.status(200).json({ list: limit ? rows.slice(-limit) : rows, more: limit > 0 && rows.length > limit })
}

export const routes: [string, Handler, Record<string, string>?][] = [
  ['/api/chat', chatHandler], ['/api/chathistory', history], ['/api/upload-images', upload as Handler],
  ['/api/entries', entries], ['/api/entries/:id', entry], ['/api/meals', meals], ['/api/meals/:id', meal],
  ['/api/access', entries, { __route: 'access' }], ['/api/settings', entries, { __route: 'settings' }],
  ['/api/water', waterHandler], ['/api/water/:id', waterHandler],
  ['/api/weights', entries, { __route: 'weights' }], ['/api/weights/:id', entries, { __route: 'weights' }],
]
