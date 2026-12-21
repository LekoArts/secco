import type { PackageManager } from 'nypm'
import type { PackageJson } from '../types'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import process from 'node:process'
import { detectPackageManager } from 'nypm'
import { relative } from 'pathe'
import { CLI_NAME } from '../constants'
import { isTruthy } from '../utils/is-truthy'
import { logger } from '../utils/logger'
import { promisifiedSpawn, setDefaultSpawnStdio } from '../utils/promisified-spawn'
import { getRestoreStatePath, isYarnBerry, readRestoreState, restoreManifestDeps } from '../utils/restore-state'

interface RestoreArgs {
  verbose?: boolean
}

function getReinstallArgs(pm: PackageManager) {
  // The restored lockfile can lag behind manifest edits made since, so let the package manager update it
  if (pm.name === 'pnpm')
    return ['install', '--no-frozen-lockfile']
  if (isYarnBerry(pm))
    return ['install', '--no-immutable']
  return ['install']
}

function writeManifest(path: string, previous: string, manifest: PackageJson) {
  const indent = previous.match(/^([ \t]+)"/m)?.[1] ?? 2
  const eol = previous.includes('\r\n')
    ? '\r\n'
    : '\n'
  const finalNewline = /\r?\n$/.test(previous)
    ? eol
    : ''
  fs.writeFileSync(path, `${JSON.stringify(manifest, null, indent).replaceAll('\n', eol)}${finalNewline}`)
}

/**
 * Undo what installing from the local registry changed in the destination: dependency versions, lockfiles, and Yarn's registry settings.
 * Then reinstall so `node_modules` matches the published packages again.
 */
export async function restore(argv: RestoreArgs) {
  const cwd = process.cwd()
  const state = readRestoreState(cwd)

  if (!state) {
    logger.info(`Nothing to restore. ${CLI_NAME} only records changes when it installs packages from its local registry.`)
    return
  }

  const pm = await detectPackageManager(cwd, { includeParentDirs: false })
  if (!pm) {
    logger.fatal(`Failed to detect package manager in ${cwd}`)
    process.exit(1)
  }

  for (const [path, original] of Object.entries(state.manifests)) {
    if (!fs.existsSync(path))
      continue

    const currentContent = fs.readFileSync(path, 'utf8')
    const { changed, manifest } = restoreManifestDeps({
      current: JSON.parse(currentContent) as PackageJson,
      original,
    })

    if (changed) {
      writeManifest(path, currentContent, manifest)
      logger.log(`Restored dependencies in \`${relative(cwd, path)}\``)
    }
  }

  for (const [path, original] of Object.entries(state.files)) {
    if (original === null) {
      if (fs.existsSync(path)) {
        fs.rmSync(path)
        logger.log(`Removed \`${relative(cwd, path)}\``)
      }
    }
    else if (!fs.existsSync(path) || fs.readFileSync(path).toString('base64') !== original.data) {
      // Write privately and swap it in, so the file (it may contain registry credentials) never has looser permissions than recorded
      const tmpPath = `${path}.secco-restore-${randomUUID()}`
      fs.writeFileSync(tmpPath, Buffer.from(original.data, 'base64'), { mode: 0o600, flag: 'wx' })
      fs.chmodSync(tmpPath, original.mode)
      fs.renameSync(tmpPath, path)
      logger.log(`Restored \`${relative(cwd, path)}\``)
    }
  }

  setDefaultSpawnStdio(argv.verbose || isTruthy(process.env.VERBOSE)
    ? 'inherit'
    : 'ignore')
  logger.log(`Reinstalling with ${pm.name}...`)

  try {
    await promisifiedSpawn([
      pm.command,
      getReinstallArgs(pm),
      { cwd },
    ])
  }
  catch (e) {
    // Keep the state so a second `secco restore` can try again
    logger.fatal(`Reinstalling failed. Fix the error and run \`${CLI_NAME} restore\` again (add \`--verbose\` to see the ${pm.name} output).`, e)
    process.exit(1)
  }

  fs.rmSync(getRestoreStatePath(cwd))
  logger.success('Restored the destination to its published packages.')
}
