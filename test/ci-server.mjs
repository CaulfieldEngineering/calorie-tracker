// The made-up home server for the simulated iPhone, with a second port the checks use to cut it off and to ask what it holds:
//   node test/ci-server.mjs     /stop  /start  /entries /water (the last thirty days, what Connect writes)
import http from 'node:http'
import { scratch, seed } from './scratch.mjs'

let s = await scratch()
await seed(s.api)
http.createServer(async (req, res) => {
  const what = req.url.slice(1)
  if (what === 'stop' && s) { await s.stop(); s = null }
  if (what === 'start' && !s) s = await scratch(undefined, undefined, true)
  const from = new Date(Date.now() - 29 * 864e5).toLocaleDateString('en-CA'), to = new Date().toLocaleDateString('en-CA')
  const list = what === 'entries' ? (await s.api('GET', `/api/entries?from=${from}&to=${to}&offsetMinutes=${-new Date().getTimezoneOffset()}`)).list : []
  if (what === 'water') return res.end(JSON.stringify((await s.api('GET', '/api/water')).list.map((w) => ({ id: w.HKUUID ?? String(w.Id), bottle: !!w.HKUUID, oz: w.oz }))))
  res.end(JSON.stringify(list.map((e) => ({ id: String(e.Id), title: e.Title, kcal: e.Calories }))))
}).listen(4595, '127.0.0.1', () => console.log('READY'))
