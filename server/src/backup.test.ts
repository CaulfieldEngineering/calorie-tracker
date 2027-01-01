// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { expect, it } from 'vitest'
import { backup } from './backup'

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

it('copies the store once a day after three, adds new photos, keeps thirty days', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cal-')), data = path.join(root, 'data'), to = path.join(root, 'to')
  fs.mkdirSync(path.join(data, 'files'), { recursive: true })
  fs.writeFileSync(path.join(data, 'files', 'a.jpg'), 'a')
  const db = new DatabaseSync(path.join(data, 'tracker.sqlite'))
  db.exec('CREATE TABLE t(x); INSERT INTO t VALUES (7)')
  expect(backup(db, data, to, new Date(2027, 0, 1, 2))).toBeNull()
  const dir = backup(db, data, to, new Date(2027, 0, 1, 3))!
  expect(path.basename(dir)).toBe('2027-01-01')
  expect(backup(db, data, to, new Date(2027, 0, 1, 4))).toBeNull()
  const copy = new DatabaseSync(path.join(dir, 'tracker.sqlite'))
  expect(copy.prepare('SELECT x FROM t').get()).toEqual({ x: 7 })
  copy.close()
  fs.writeFileSync(path.join(data, 'files', 'b.jpg'), 'b')
  for (let n = 2; n <= 33; n++) backup(db, data, to, new Date(2027, 0, n, 5))
  expect(fs.readdirSync(to).filter((n) => n.startsWith('2027')).length).toBe(30)
  expect(fs.readdirSync(path.join(to, 'files'))).toEqual(['a.jpg', 'b.jpg'])
  db.close()
  fs.rmSync(root, { recursive: true })
})
