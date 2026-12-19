import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import fs from 'fs-extra'
import { join } from 'pathe'
import { resetStorage } from '../reset-storage'

describe('resetStorage', () => {
  let storage: string

  beforeEach(() => {
    storage = join(mkdtempSync(join(tmpdir(), 'secco-reset-storage-')), 'storage')
    fs.outputJsonSync(join(storage, 'published/package.json'), {})
    fs.outputJsonSync(join(storage, '@scope/published/package.json'), {})
    fs.outputJsonSync(join(storage, 'from-npm/package.json'), {})
    fs.outputFileSync(join(storage, 'htpasswd'), 'secco:x')
  })

  afterEach(() => {
    rmSync(join(storage, '..'), { recursive: true, force: true })
  })

  it('removes published packages and users but keeps the npm cache', () => {
    fs.outputJsonSync(join(storage, '.verdaccio-db.json'), {
      list: ['published', '@scope/published'],
      secret: 's',
    })

    resetStorage(storage)

    expect(existsSync(join(storage, 'published'))).toBe(false)
    expect(existsSync(join(storage, '@scope/published'))).toBe(false)
    expect(existsSync(join(storage, 'htpasswd'))).toBe(false)
    expect(existsSync(join(storage, 'from-npm/package.json'))).toBe(true)
    expect(fs.readJsonSync(join(storage, '.verdaccio-db.json'))).toEqual({ list: [], secret: 's' })
  })

  it('only removes users when there is no database yet', () => {
    resetStorage(storage)

    expect(existsSync(join(storage, 'htpasswd'))).toBe(false)
    expect(existsSync(join(storage, 'from-npm/package.json'))).toBe(true)
  })

  it.each([
    ['unreadable', '{'],
    ['without a list', '{"list":"published"}'],
    ['escaping the storage', '{"list":["../outside"]}'],
  ])('removes the whole storage when the database is %s', (_, contents) => {
    fs.outputFileSync(join(storage, '.verdaccio-db.json'), contents)

    resetStorage(storage)

    expect(existsSync(storage)).toBe(false)
  })
})
