import type { Destination, PackageJson } from '../types'
import type { PromisifiedSpawnArgs } from '../utils/promisified-spawn'
import { destr } from 'destr'
import { execa } from 'execa'
import fs from 'fs-extra'
import { join } from 'pathe'
import { getAbsolutePathsForDestinationPackages } from '../utils/initial-setup'
import { logger } from '../utils/logger'
import { promisifiedSpawn } from '../utils/promisified-spawn'
import { getRestoreFiles, isYarnBerry, recordRestoreState } from '../utils/restore-state'
import { setNpmTagInDeps, WORKSPACE_DEP_FIELDS } from '../utils/set-npm-tag-in-deps'
import { getAddDependenciesCmd, getInstallCmd } from './add-dependencies'
import { REGISTRY_URL } from './verdaccio-config'

interface InstallPackagesArgs {
  packagesToInstall: Array<string>
  newlyPublishedPackageVersions: Record<string, string>
  destination: Destination
}

export async function installPackages({ newlyPublishedPackageVersions, packagesToInstall, destination }: InstallPackagesArgs) {
  const { pm, hasWorkspaces } = destination
  const { name } = pm

  const listOfPackagesToInstall = packagesToInstall.map(p => ` - ${p}`).join('\n')
  logger.log(`Installing packages from local registry:\n${listOfPackagesToInstall}`)

  const cwd = process.cwd()
  const workspaceManifestPaths = hasWorkspaces
    ? [
        ...getAbsolutePathsForDestinationPackages(),
      ].map(absPath => join(absPath, 'package.json'))
    : []
  recordRestoreState({
    cwd,
    manifestPaths: hasWorkspaces
      ? workspaceManifestPaths
      : [
          join(cwd, 'package.json'),
        ],
    packages: packagesToInstall,
    // With workspaces secco only rewrites existing entries in these fields, so it doesn't touch the others
    onlyListedIn: hasWorkspaces
      ? WORKSPACE_DEP_FIELDS
      : undefined,
    files: getRestoreFiles(pm),
  })

  let externalRegistry = false
  let env: NodeJS.ProcessEnv = {}

  if (isYarnBerry(pm)) {
    externalRegistry = true

    await execa`yarn config set npmRegistryServer ${REGISTRY_URL}`
    await execa`yarn config set unsafeHttpWhitelist --json ["localhost"]`
    // secco tries to look at node_modules paths, so Yarn plug'n'play is not suitable
    await execa`yarn config set nodeLinker node-modules`
    // In pull requests these values would be enabled, breaking the installation
    await execa`yarn config set enableHardenedMode false`
    await execa`yarn config set enableImmutableInstalls false`
  }

  if (name === 'bun') {
    externalRegistry = true
    env = { BUN_CONFIG_REGISTRY: REGISTRY_URL }
  }

  let installCmd!: PromisifiedSpawnArgs

  if (hasWorkspaces) {
    workspaceManifestPaths.forEach((pkgJsonPath) => {
      const packageJson = destr<PackageJson>(fs.readFileSync(pkgJsonPath, 'utf8'))
      const { changed, updatedPkgJson } = setNpmTagInDeps({ packageJson, packagesToInstall, newlyPublishedPackageVersions })

      if (changed) {
        logger.debug(`Adjusting dependencies in ${pkgJsonPath} to use newly published versions.`)

        fs.outputJSONSync(pkgJsonPath, updatedPkgJson, { spaces: 2 })
      }
    })

    installCmd = getInstallCmd({ pm, externalRegistry, env })
  }
  else {
    const packages = packagesToInstall.map((p) => {
      const pkgVersion = newlyPublishedPackageVersions[p]
      return `${p}@${pkgVersion}`
    })
    installCmd = getAddDependenciesCmd({ packages, pm, externalRegistry, env })
  }

  try {
    await promisifiedSpawn(installCmd)

    logger.success('Installation finished successfully!')
  }
  catch (e) {
    // Thrown instead of exiting, so watch mode can report it and keep running
    throw new Error('Installation from local registry failed', { cause: e })
  }
}
