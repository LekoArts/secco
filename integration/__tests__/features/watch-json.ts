import type { JsonWatchEvent } from '../../../src/utils/json-output'
import { appendFile, readFile } from 'node:fs/promises'
import getPort from 'get-port'
import { join } from 'pathe'
import { presets } from '../../presets'

const WAIT = { timeout: 20_000, interval: 100 }

describe('watch mode with --json', () => {
  it('should print one JSON event per line on stdout', async () => {
    const app = await presets.kitchenSink.commit()
    process.env.SECCO_VERDACCIO_PORT = (await getPort()).toString()

    let watcher: ReturnType<typeof app.watch> | undefined

    try {
      // Installs the package, so watch mode can copy right away
      const setup = app.cliStreams(['--scan-once', '--force-verdaccio'])
      expect(setup.exitCode, setup.stderr + setup.stdout).toBe(0)

      const running = app.watch(['--json'])
      watcher = running
      // Every line on stdout must be JSON, logs go to stderr
      const events = () => running.getStdout().split('\n').filter(Boolean).map(line => JSON.parse(line) as JsonWatchEvent)

      await vi.waitFor(() => expect(events()).toContainEqual(expect.objectContaining({ event: 'ready' })), WAIT)
      const ready = events().find(e => e.event === 'ready')
      expect(ready).toMatchObject({
        event: 'ready',
        mode: 'copy',
        packages: ['say-hello-world'],
        // index.mjs and package.json
        copiedFiles: 2,
      })
      expect(events().some(e => e.event === 'copied')).toBe(false)

      const marker = `// watch-json-${Date.now()}`
      await appendFile(join(app.dir, 'source/index.mjs'), `\n${marker}\n`)

      await vi.waitFor(() => expect(events()).toContainEqual({ event: 'copied', package: 'say-hello-world', file: 'index.mjs' }), WAIT)
      expect(await readFile(join(app.dir, 'destination/node_modules/say-hello-world/index.mjs'), 'utf-8')).toContain(marker)

      await running.stop()
      watcher = undefined

      expect(events().at(-1)).toEqual({ event: 'exit', ok: true, signal: 'SIGTERM' })
      expect(running.getOutput()).toContain('Copied `index.mjs`')
    }
    finally {
      await watcher?.stop()
      await app.cleanup()
    }
  })
})
