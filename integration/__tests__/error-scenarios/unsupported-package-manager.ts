import type { JsonErrorResult } from '../../../src/utils/json-output'
import { readFile } from 'node:fs/promises'
import { join } from 'pathe'
import { presets } from '../../presets'

describe('unsupported package manager', () => {
  it('should refuse to publish for a Deno destination and leave manifests untouched', async () => {
    const app = await presets.kitchenSink.clone().setPackageManager('deno', '2.5.0').commit()
    const destinationManifestPath = join(app.dir, 'destination/package.json')
    const sourceManifestPath = join(app.dir, 'source/package.json')

    try {
      const destinationBefore = await readFile(destinationManifestPath, 'utf-8')
      const sourceBefore = await readFile(sourceManifestPath, 'utf-8')

      const { exitCode, stdout } = app.cliStreams(['--scan-once', '--force-verdaccio', '--json'])

      expect(exitCode).toBe(1)
      expect(JSON.parse(stdout) as JsonErrorResult).toMatchObject({
        ok: false,
        error: { message: 'secco can\'t install packages with deno. Installing through the local registry supports npm, pnpm, Yarn and Bun.' },
      })
      expect(await readFile(destinationManifestPath, 'utf-8')).toBe(destinationBefore)
      expect(await readFile(sourceManifestPath, 'utf-8')).toBe(sourceBefore)
    }
    finally {
      await app.cleanup()
    }
  })
})
