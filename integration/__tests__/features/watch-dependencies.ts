import type { JsonSuccessResult } from '../../../src/utils/json-output'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { execaSync } from 'execa'
import getPort from 'get-port'
import { join } from 'pathe'
import { presets } from '../../presets'

const DEPS_CHANGED = 'Dependencies of `say-hello-world` changed'
const RESTART_HINT = 'Restart secco to install them.'
const WAIT = { timeout: 20_000, interval: 100 }

function countOf(haystack: string, needle: string) {
  return haystack.split(needle).length - 1
}

describe('watch mode', () => {
  it('should leave a package.json with new dependencies for the next run to install', async () => {
    // Created per attempt so a retry starts from an unmodified fixture
    const app = await presets.kitchenSink.commit()
    process.env.SECCO_VERDACCIO_PORT = (await getPort()).toString()

    const sourceManifestPath = join(app.dir, 'source/package.json')
    const sourceIndexPath = join(app.dir, 'source/index.mjs')
    const installedDir = join(app.dir, 'destination/node_modules/say-hello-world')
    const installedManifest = async () => JSON.parse(await readFile(join(installedDir, 'package.json'), 'utf-8')) as { dependencies?: Record<string, string> }

    let watcher: ReturnType<typeof app.watch> | undefined

    try {
      const setup = app.cliStreams(['--scan-once', '--force-verdaccio', '--json'])
      expect(setup.exitCode, setup.stderr).toBe(0)
      expect(JSON.parse(setup.stdout) as JsonSuccessResult).toMatchObject({ ok: true, mode: 'verdaccio' })

      const running = app.watch()
      watcher = running
      const output = () => running.getOutput()
      await vi.waitFor(() => expect(output()).toContain('Copied `package.json`'), WAIT)

      const manifest = JSON.parse(await readFile(sourceManifestPath, 'utf-8')) as Record<string, unknown>
      await writeFile(sourceManifestPath, JSON.stringify({
        ...manifest,
        dependencies: { picocolors: '1.1.1' },
      }, null, 2))
      await writeFile(sourceIndexPath, `import pc from 'picocolors'\n\n${(await readFile(sourceIndexPath, 'utf-8')).replace(`console.log('Hello World!')`, `console.log(pc.bold('Hello World!'))`)}`)
      await vi.waitFor(() => expect(output()).toContain(DEPS_CHANGED), WAIT)

      // A later edit that doesn't touch dependencies must not sneak the new manifest in either
      const depsChangedLogs = countOf(output(), DEPS_CHANGED)
      await writeFile(sourceManifestPath, JSON.stringify({
        ...manifest,
        description: 'Says hello',
        dependencies: { picocolors: '1.1.1' },
      }, null, 2))
      await vi.waitFor(async () => {
        const secondCheck = countOf(output(), DEPS_CHANGED) > depsChangedLogs
        const copied = Boolean((await installedManifest()).dependencies?.picocolors)
        expect(secondCheck || copied).toBe(true)
      }, WAIT)

      const marker = `// watch-dependencies-${Date.now()}`
      await appendFile(sourceIndexPath, `\n${marker}\n`)
      await vi.waitFor(async () => expect(await readFile(join(installedDir, 'index.mjs'), 'utf-8')).toContain(marker), WAIT)

      await running.stop()
      watcher = undefined

      expect((await installedManifest()).dependencies?.picocolors).toBeUndefined()
      expect(output()).toContain(RESTART_HINT)

      const restart = app.cliStreams(['--scan-once'])
      expect(restart.exitCode, restart.stderr + restart.stdout).toBe(0)
      expect(restart.stderr + restart.stdout).toContain('Publishing `say-hello-world@')

      const { stdout } = execaSync(process.execPath, ['bin.mjs'], {
        cwd: join(app.dir, 'destination'),
      })
      expect(stdout).toContain('Hello World!')
    }
    finally {
      await watcher?.stop()
      await app.cleanup()
    }
  })
})
