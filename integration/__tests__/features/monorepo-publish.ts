import type { JsonSuccessResult } from '../../../src/utils/json-output'
import type { Application } from '../../models/application'
import { readdir, readFile } from 'node:fs/promises'
import { execaSync } from 'execa'
import getPort from 'get-port'
import { join } from 'pathe'
import { fileExists } from '../../helpers/files'
import { presets } from '../../presets'

const PACKAGES = {
  'secco-fixture-core': { dir: 'core', version: '1.0.0' },
  'secco-fixture-utils': { dir: 'utils', version: '2.0.0' },
  '@secco-fixtures/app': { dir: 'app', version: '3.0.0' },
} as const

type PackageName = keyof typeof PACKAGES

interface Manifest {
  version: string
  dependencies?: Record<string, string>
}

async function readJson<T>(path: string) {
  return JSON.parse(await readFile(path, 'utf-8')) as T
}

/**
 * Several packages that depend on each other are published at the same time. Each package must be published with its own temporary version, and must point at the temporary versions of its siblings (and not at a version that was already rewritten for publishing).
 */
describe('monorepo publishing', () => {
  let app: Application
  let port: string
  const originalManifests = new Map<string, string>()

  const installed = (name: PackageName) => readJson<Manifest>(join(app.dir, 'destination/node_modules', name, 'package.json'))
  const storageDir = () => join(app.dir, 'tmp/verdaccio', `storage-${port}`)

  beforeAll(async () => {
    app = await presets.monorepo.commit()
    port = (await getPort()).toString()
    process.env.SECCO_VERDACCIO_PORT = port

    for (const { dir } of Object.values(PACKAGES)) {
      const path = join(app.dir, 'source/packages', dir, 'package.json')
      originalManifests.set(path, await readFile(path, 'utf-8'))
    }
  })

  afterAll(async () => {
    await app.cleanup()
  })

  async function expectConsistentInstall() {
    const versions = Object.fromEntries(await Promise.all(
      (Object.keys(PACKAGES) as Array<PackageName>).map(async name => [name, (await installed(name)).version] as const),
    )) as Record<PackageName, string>

    const postfixes = new Set<string>()
    for (const [name, version] of Object.entries(versions)) {
      const match = version.match(/^(\d+\.\d+\.\d+)-secco-(.+)$/)
      expect(match, `${name}@${version}`).not.toBeNull()
      expect(match![1]).toBe(PACKAGES[name as PackageName].version)
      expect(match![2]).not.toContain('secco')
      postfixes.add(match![2])
    }
    // All packages of one run share the same temporary version postfix
    expect(postfixes.size).toBe(1)

    // Siblings point at exactly the version that was published for them
    expect((await installed('secco-fixture-utils')).dependencies).toEqual({
      'secco-fixture-core': versions['secco-fixture-core'],
    })
    expect((await installed('@secco-fixtures/app')).dependencies).toEqual({
      'secco-fixture-core': versions['secco-fixture-core'],
      'secco-fixture-utils': versions['secco-fixture-utils'],
    })

    // The installed packages work together
    const { stdout } = execaSync(process.execPath, ['bin.mjs'], {
      cwd: join(app.dir, 'destination'),
    })
    expect(stdout).toBe('Hello, secco! Hello, world!')

    // The source is left exactly as it was
    for (const [path, contents] of originalManifests)
      expect(await readFile(path, 'utf-8')).toBe(contents)
    expect(await fileExists(join(app.dir, 'source/.npmrc'))).toBe(false)
    for (const { dir } of Object.values(PACKAGES))
      expect(await fileExists(join(app.dir, 'source/packages', dir, '.npmrc'))).toBe(false)

    return versions
  }

  it('should publish interdependent packages and install them', async () => {
    const [exitCode, logs] = app.cli(['--scan-once', '--force-verdaccio'], { verbose: true })

    for (const name of Object.keys(PACKAGES))
      logs.should.contain(`[log] Published \`${name}@`)
    logs.should.contain('[success] Installation finished successfully!')
    expect(exitCode).toBe(0)

    await expectConsistentInstall()
  })

  it('should keep child process output off stdout with --json', async () => {
    const { exitCode, stdout, stderr } = app.cliStreams(['--scan-once', '--force-verdaccio', '--json'], { verbose: true })

    expect(exitCode).toBe(0)
    const lines = stdout.trim().split('\n')
    expect(lines).toHaveLength(1)
    const result = JSON.parse(lines[0]) as JsonSuccessResult
    expect(result).toMatchObject({ ok: true, mode: 'verdaccio', copiedFiles: 0 })
    expect([...result.packages].sort()).toEqual(Object.keys(PACKAGES).sort())
    expect(stderr).toContain('[success] Installation finished successfully!')

    await expectConsistentInstall()
  })

  it('should forget packages and users of the previous run when Verdaccio starts again', async () => {
    const before = (await installed('secco-fixture-core')).version

    const [exitCode, logs] = app.cli(['--scan-once', '--force-verdaccio'], { verbose: true })

    logs.should.contain('[success] Installation finished successfully!')
    expect(exitCode).toBe(0)

    const versions = await expectConsistentInstall()
    expect(versions['secco-fixture-core']).not.toBe(before)

    // Only this run's versions are left in the registry
    const packument = await readJson<{ versions: Record<string, unknown> }>(join(storageDir(), 'secco-fixture-core', 'package.json'))
    expect(Object.keys(packument.versions)).toEqual([versions['secco-fixture-core']])
    // Only this run's user is left
    const users = (await readFile(join(storageDir(), 'htpasswd'), 'utf-8')).trim().split('\n')
    expect(users).toHaveLength(1)
    expect((await readdir(storageDir())).sort()).toEqual(expect.arrayContaining(['@secco-fixtures', 'secco-fixture-core', 'secco-fixture-utils']))
  })
})
