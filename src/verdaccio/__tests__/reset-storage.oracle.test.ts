import type { Observation, Verdict } from '@tanstack/oracles'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import fc from 'fast-check'
import fs from 'fs-extra'
import { join } from 'pathe'
import { resetStorage } from '../reset-storage'

const NAMES = ['a', 'b', '@scope/c', '@scope/d', 'e'] as const

interface History {
  /** Packages secco published in an earlier run (listed in the database) */
  published: Array<string>
  /** Packages Verdaccio cached from npm (not listed) */
  cached: Array<string>
  htpasswd: boolean
  db: 'valid' | 'missing' | 'corrupt' | 'not-a-list' | 'path-traversal'
}

interface Snapshot {
  exists: boolean
  packages: Array<string>
  htpasswd: boolean
  list: unknown
}

const history: fc.Arbitrary<History> = fc.uniqueArray(fc.constantFrom(...NAMES), { maxLength: NAMES.length }).chain(names =>
  fc.record({
    published: fc.subarray(names),
    cached: fc.constant(names),
    htpasswd: fc.boolean(),
    db: fc.constantFrom('valid', 'valid', 'valid', 'missing', 'corrupt', 'not-a-list', 'path-traversal'),
  }).map(h => ({
    ...h,
    cached: h.cached.filter(name => !h.published.includes(name)),
  })),
)

function model({ published, cached, htpasswd, db }: History): Snapshot {
  switch (db) {
    case 'valid':
      return {
        exists: true,
        packages: [...cached].sort(),
        htpasswd: false,
        list: [],
      }
    case 'missing':
      // Without a database nothing was published yet: keep the cache, drop old users
      return {
        exists: published.length + cached.length > 0 || htpasswd,
        packages: [
          ...cached,
          ...published,
        ].sort(),
        htpasswd: false,
        list: undefined,
      }
    default:
      // A database that can't be trusted wipes everything, like before
      return {
        exists: false,
        packages: [],
        htpasswd: false,
        list: undefined,
      }
  }
}

function writeStorage(storage: string, { published, cached, htpasswd, db }: History) {
  for (const name of [
    ...published,
    ...cached,
  ])
    fs.outputJsonSync(join(storage, name, 'package.json'), { name })
  if (htpasswd)
    fs.outputFileSync(join(storage, 'htpasswd'), 'secco:{SHA}x:autocreated\n')
  const dbPath = join(storage, '.verdaccio-db.json')
  if (db === 'valid') {
    fs.outputJsonSync(dbPath, { list: published, secret: 'keep-me' })
  }
  else if (db === 'corrupt') {
    fs.outputFileSync(dbPath, '{"list": [')
  }
  else if (db === 'not-a-list') {
    fs.outputJsonSync(dbPath, { list: 'a' })
  }
  else if (db === 'path-traversal') {
    fs.outputJsonSync(dbPath, {
      list: [...published, '../outside'],
    })
  }
}

function snapshot(storage: string): Snapshot {
  if (!fs.existsSync(storage)) {
    return {
      exists: false,
      packages: [],
      htpasswd: false,
      list: undefined,
    }
  }
  const packages = NAMES.filter(name => fs.existsSync(join(storage, name, 'package.json')))
  const dbPath = join(storage, '.verdaccio-db.json')
  const db = fs.existsSync(dbPath)
    ? fs.readJsonSync(dbPath) as { list: unknown, secret?: string }
    : undefined
  return {
    exists: true,
    packages: [...packages].sort(),
    htpasswd: fs.existsSync(join(storage, 'htpasswd')),
    list: db?.list,
  }
}

function drive(history: History, observe: (checkpoint: string, value: unknown) => void) {
  const root = mkdtempSync(join(tmpdir(), 'secco-reset-storage-'))
  const storage = join(root, 'storage')
  const outside = join(root, 'outside')
  fs.outputFileSync(join(outside, 'package.json'), '{}')
  try {
    writeStorage(storage, history)
    resetStorage(storage)
    observe('storage', snapshot(storage))
    observe('outsideKept', fs.existsSync(join(outside, 'package.json')))
    if (history.db === 'valid')
      observe('otherDbFieldsKept', fs.readJsonSync(join(storage, '.verdaccio-db.json')).secret === 'keep-me')
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function observationOf(observations: ReadonlyArray<Observation>, checkpoint: string) {
  return observations.findLast(observation => observation.checkpoint === checkpoint)?.value
}

const law = 'reset forgets secco\'s packages and users and keeps the npm cache'

oracleProperty<History, Snapshot>({
  id: 'reset-storage.keeps-cache',
  law: {
    statement: 'Resetting the storage removes every package listed in Verdaccio\'s database (the ones secco published) and the htpasswd users, empties the list, keeps the other database fields and every package Verdaccio cached from npm. Without a database only the users are removed. A database that is unreadable, malformed, or lists a name that could leave the storage directory removes the whole storage and never touches anything outside of it.',
    authority: 'src/verdaccio/reset-storage.ts; Verdaccio adds every published version\'s package to the database list (@verdaccio/store addVersion)',
    limits: 'Package directories only contain a package.json; tarballs are irrelevant to which directories are removed.',
  },
  owns: ['src/verdaccio/reset-storage.ts#resetStorage'],
  histories: {
    arbitrary: history,
    runs: 100,
    fixedSeeds: [1, 2],
  },
  model,
  driver: drive,
  check: (history, observations, expected): Verdict =>
    differs('storage after reset', law, observationOf(observations, 'storage'), expected)
    ?? differs('directory outside of the storage', law, observationOf(observations, 'outsideKept'), true)
    ?? (history.db === 'valid'
      ? differs('other database fields', law, observationOf(observations, 'otherDbFieldsKept'), true)
      : undefined)
    ?? pass,
})
