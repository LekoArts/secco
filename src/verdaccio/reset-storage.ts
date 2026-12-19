import fs from 'fs-extra'
import { join } from 'pathe'

// Verdaccio's local-storage database. Its `list` holds every package that was published to this registry (as opposed to proxied from npm).
const DB_FILE = '.verdaccio-db.json'
const PACKAGE_NAME = /^(?:@[^/\\]+\/)?[^/\\]+$/

function isPackageName(name: unknown): name is string {
  return typeof name === 'string' && PACKAGE_NAME.test(name) && !name.split('/').some(part => part === '.' || part === '..')
}

/**
 * Prepare the storage for a fresh start: forget every package secco published and every user it registered, but keep the packages Verdaccio cached from npm. Re-downloading those on every start roughly doubles install times.
 *
 * If the database can't be read, the whole storage is removed.
 */
export function resetStorage(storage: string) {
  const dbPath = join(storage, DB_FILE)
  let db: unknown

  try {
    db = JSON.parse(fs.readFileSync(dbPath, 'utf-8'))
  }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      fs.removeSync(storage)
    else
      fs.removeSync(join(storage, 'htpasswd'))
    return
  }

  const list = (db as { list?: unknown } | null)?.list
  if (!Array.isArray(list) || !list.every(isPackageName)) {
    fs.removeSync(storage)
    return
  }

  for (const name of list)
    fs.removeSync(join(storage, name))

  fs.removeSync(join(storage, 'htpasswd'))
  fs.outputFileSync(dbPath, JSON.stringify({ ...(db as Record<string, unknown>), list: [] }))
}
