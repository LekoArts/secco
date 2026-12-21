import type { PackageManager, PackageManagerName } from 'nypm'
import type { PromisifiedSpawnArgs } from '../utils/promisified-spawn'
import { REGISTRY_URL } from './verdaccio-config'

interface GetAddDependenciesCmdArgs {
  packages: Array<string>
  pm: PackageManager
  externalRegistry?: boolean
  env?: NodeJS.ProcessEnv
}

interface GetInstallCmdArgs {
  pm: PackageManager
  externalRegistry?: boolean
  env?: NodeJS.ProcessEnv
}

const addMap: Partial<Record<PackageManagerName, 'install' | 'add'>> = {
  npm: 'install',
  pnpm: 'add',
  yarn: 'add',
  bun: 'add',
}

// Bun caches registry manifests for a few minutes, so it wouldn't see the versions secco just published. This only skips the manifest cache, package tarballs are still cached.
function noManifestCacheFlag(pm: PackageManager) {
  return pm.name === 'bun'
    ? '--no-cache'
    : null
}

const exactMap: Partial<Record<PackageManagerName, '--save-exact' | '--exact'>> = {
  npm: '--save-exact',
  pnpm: '--save-exact',
  yarn: '--exact',
  bun: '--exact',
}

export function isSupportedPackageManager(pm: PackageManager) {
  return Boolean(addMap[pm.name] && exactMap[pm.name])
}

export function getAddDependenciesCmd({ packages, pm, externalRegistry = false, env = {} }: GetAddDependenciesCmdArgs) {
  if (!isSupportedPackageManager(pm)) {
    throw new Error(`Unsupported package manager: ${pm.name}`)
  }

  const commands: PromisifiedSpawnArgs = [
    pm.command,
    [
      addMap[pm.name],
      ...packages,
      exactMap[pm.name],
      !externalRegistry
        ? `--registry=${REGISTRY_URL}`
        : null,
      pm.name === 'npm'
        ? '--legacy-peer-deps'
        : null,
      noManifestCacheFlag(pm),
    ].filter(Boolean),
    { env },
  ]

  return commands
}

export function getInstallCmd({ pm, externalRegistry = false, env = {} }: GetInstallCmdArgs) {
  if (!isSupportedPackageManager(pm)) {
    throw new Error(`Unsupported package manager: ${pm.name}`)
  }

  const commands: PromisifiedSpawnArgs = [
    pm.command,
    [
      'install',
      !externalRegistry
        ? `--registry=${REGISTRY_URL}`
        : null,
      noManifestCacheFlag(pm),
    ].filter(Boolean),
    { env },
  ]

  return commands
}
