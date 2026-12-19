import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { createFileCopier } from '../copy-file'

describe('createFileCopier', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'secco-copy-file-'))
    await writeFile(join(dir, 'source.js'), 'content')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('creates missing directories and copies the file', async () => {
    const copy = createFileCopier()
    await copy(join(dir, 'source.js'), join(dir, 'out/deep/a.js'))
    await copy(join(dir, 'source.js'), join(dir, 'out/deep/b.js'))

    expect(await readFile(join(dir, 'out/deep/a.js'), 'utf-8')).toBe('content')
    expect(await readFile(join(dir, 'out/deep/b.js'), 'utf-8')).toBe('content')
  })

  it('creates a directory again after it was removed and a copy failed', async () => {
    const copy = createFileCopier()
    await copy(join(dir, 'source.js'), join(dir, 'out/a.js'))
    await rm(join(dir, 'out'), { recursive: true })

    await expect(copy(join(dir, 'source.js'), join(dir, 'out/a.js'))).rejects.toThrow()
    await copy(join(dir, 'source.js'), join(dir, 'out/a.js'))

    expect(await readFile(join(dir, 'out/a.js'), 'utf-8')).toBe('content')
  })
})
