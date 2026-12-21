import type { JsonSuccessResult } from '../../../src/utils/json-output'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import getPort from 'get-port'
import { join } from 'pathe'
import { SeccoCLI } from '../../helpers/invoke-cli'
import { renameFixture } from '../../helpers/renamer'
import { presets } from '../../presets'

// bun.lockb (Bun < 1.2) is binary, CI runs Bun 1.2 which writes bun.lock
const LOCKFILES = [
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
]

describe('restore', () => {
  it('should undo the local registry install and keep the user\'s own edits', async () => {
    const app = await presets.kitchenSink.commit()
    process.env.SECCO_VERDACCIO_PORT = (await getPort()).toString()

    const destinationDir = join(app.dir, 'destination')
    const manifestPath = join(destinationDir, 'package.json')
    const readManifest = async () => JSON.parse(await readFile(manifestPath, 'utf-8')) as Record<string, any>

    try {
      const original = await readManifest()

      const setup = app.cliStreams(['--scan-once', '--force-verdaccio', '--json'])
      expect(setup.exitCode, setup.stderr).toBe(0)
      expect(JSON.parse(setup.stdout) as JsonSuccessResult).toMatchObject({ ok: true, mode: 'verdaccio' })
      expect((await readManifest()).dependencies['say-hello-world']).toContain('-secco-')

      // An edit made after the secco run that restore must not throw away
      const edited = await readManifest()
      edited.description = 'edited after secco'
      await writeFile(manifestPath, `${JSON.stringify(edited, null, 2)}\n`)

      const [exitCode, logs] = app.cli(['restore'])
      expect(exitCode).toBe(0)
      logs.should.contain('Restored dependencies in `package.json`')
      logs.should.contain('Restored the destination to its published packages.')

      expect(await readManifest()).toEqual({ ...original, description: 'edited after secco' })

      const lockfiles = LOCKFILES.filter(file => existsSync(join(destinationDir, file)))
      expect(lockfiles).not.toHaveLength(0)
      for (const lockfile of lockfiles)
        expect(await readFile(join(destinationDir, lockfile), 'latin1')).not.toContain('-secco-')

      // The fixture has no .yarnrc.yml, so the one secco's `yarn config set` calls created must be gone. Yarn Berry then goes back to Plug'n'Play, so there's no node_modules to look into
      const isYarnBerry = app.packageManager.startsWith('yarn@') && !app.packageManager.startsWith('yarn@1.')
      expect(existsSync(join(destinationDir, '.yarnrc.yml'))).toBe(false)
      if (!isYarnBerry) {
        const installed = JSON.parse(await readFile(join(destinationDir, 'node_modules/say-hello-world/package.json'), 'utf-8')) as { version: string }
        expect(installed.version).toBe('0.0.2')
      }

      const [secondExitCode, secondLogs] = app.cli(['restore'])
      expect(secondExitCode).toBe(0)
      secondLogs.should.contain('Nothing to restore.')
    }
    finally {
      await app.cleanup()
    }
  })

  it('should restore the workspace packages of a destination with workspaces', async () => {
    const app = await presets.kitchenSinkWorkspaces.commit()
    if (process.env.INTEGRATION_PM_NAME === 'pnpm')
      await renameFixture(app, 'destination', 'pnpm-workspace.yaml')
    process.env.SECCO_VERDACCIO_PORT = (await getPort()).toString()

    const destinationDir = join(app.dir, 'destination')
    const workspaceManifestPath = join(destinationDir, 'packages/destination-workspaces/package.json')

    try {
      const original = await readFile(workspaceManifestPath, 'utf-8')

      const [setupExitCode, setupLogs] = app.cli(['--scan-once'])
      expect(setupExitCode).toBe(0)
      setupLogs.should.contain('[success] Installation finished successfully!')
      expect(await readFile(workspaceManifestPath, 'utf-8')).toContain('-secco-')

      const [exitCode, logs] = app.cli(['restore'])
      expect(exitCode).toBe(0)
      logs.should.contain('Restored dependencies in `packages/destination-workspaces/package.json`')

      expect(JSON.parse(await readFile(workspaceManifestPath, 'utf-8'))).toEqual(JSON.parse(original))
      for (const lockfile of LOCKFILES.filter(file => existsSync(join(destinationDir, file))))
        expect(await readFile(join(destinationDir, lockfile), 'latin1')).not.toContain('-secco-')
    }
    finally {
      await app.cleanup()
    }
  })

  it('should reject arguments', () => {
    const [exitCode, logs] = SeccoCLI().setFixture('empty').invoke(['restore', 'say-hello-world'])

    expect(exitCode).toBe(1)
    logs.should.contain('`secco restore` doesn\'t take arguments: say-hello-world')
  })
})
