/**
 * The nightly copy. Once a day, after 3 AM (or as soon after as the server runs), the store goes as one whole file to
 * <backupDir>/<day>/tracker.sqlite and photos not copied before go to <backupDir>/files. Thirty days are kept.
 * The way back: stop the server, put tracker.sqlite and files in the data folder, start it again.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** The folder written, or null when there was nothing to do. */
export function backup(db: DatabaseSync, dataDir: string, backupDir: string, now = new Date()): string | null {
  const to = path.join(backupDir, dayOf(now))
  if (now.getHours() < 3 || fs.existsSync(path.join(to, 'tracker.sqlite'))) return null
  const whole = path.join(dataDir, 'backup.tmp.sqlite')
  fs.rmSync(whole, { force: true })
  db.exec(`VACUUM INTO '${whole.replaceAll("'", "''")}'`)
  fs.mkdirSync(to, { recursive: true })
  // The name is given last, so a copy cut short is made again.
  fs.copyFileSync(whole, path.join(to, 'tracker.part'))
  fs.renameSync(path.join(to, 'tracker.part'), path.join(to, 'tracker.sqlite'))
  fs.rmSync(whole, { force: true })
  const files = path.join(dataDir, 'files')
  if (fs.existsSync(files)) fs.cpSync(files, path.join(backupDir, 'files'), { recursive: true, force: false, errorOnExist: false })
  const old = fs.readdirSync(backupDir).filter((n) => /^\d{4}-\d\d-\d\d$/.test(n)).sort()
  for (const n of old.slice(0, Math.max(0, old.length - 30))) fs.rmSync(path.join(backupDir, n), { recursive: true })
  return to
}
