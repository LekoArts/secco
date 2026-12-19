import type { PackageJson, PackageNamesToFilePath } from '../types'
import type { AdjustPackageJsonArgs } from '../verdaccio'
import destr from 'destr'
import fs from 'fs-extra'
import { CLI_NAME } from '../constants'
import { getSourcePackageJsonPath } from '../utils/file'
import { registerCleanupTask } from '../verdaccio/cleanup-tasks'
import { logger } from './logger'
import { getCatalogsFromWorkspaceManifest, readWorkspaceManifest } from './pnpm'

/**
 * Edit package.json to:
 * - Adjust version to temporary "secco" version
 * - Change version selectors for dependencies that will be published (to make sure they are installed)
 * - Adjust 'workspace:' versions to 'latest' (if pnpm is used with workspaces)
 * - Adjust 'catalog:' versions to versions defined in workspace (if pnpm is used with workspaces)
 *
 * The entries that a consumer installs live in `dependencies`, `peerDependencies`
 * and `optionalDependencies`; all three are adjusted. `devDependencies` are not.
 */
const INSTALL_DEPENDENCY_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies'] as const

/**
 * Read the current version of every package that is about to be published. Publishing rewrites the `version` in each package.json, so packages that are published at the same time must read their siblings' versions before any of them is rewritten.
 */
export function readPackageVersions(packagesToPublish: Array<string>, packageNamesToFilePath: PackageNamesToFilePath) {
  const versions = new Map<string, string>()

  for (const packageName of packagesToPublish) {
    const srcPath = getSourcePackageJsonPath(packageName, packageNamesToFilePath)

    if (!srcPath)
      continue

    const version = destr<PackageJson>(fs.readFileSync(srcPath, 'utf-8'))?.version

    if (version)
      versions.set(packageName, version)
  }

  return versions
}

export function adjustPackageJson({ sourcePkgJsonPath, packageName, packagesToPublish, packageVersions, ignorePackageJsonChanges, versionPostfix, source }: AdjustPackageJsonArgs) {
  // Check if package depends on any other package that will be published. Adjust version selector to point to "secco" version so that local registry is used for those dependencies.

  const sourcePkgJsonString = fs.readFileSync(sourcePkgJsonPath, 'utf-8')
  const sourcePkgJson = destr<PackageJson>(sourcePkgJsonString)

  // Overwrite version with "secco" name
  sourcePkgJson.version = `${sourcePkgJson.version}-${CLI_NAME}-${versionPostfix}`

  packagesToPublish.forEach((pkgToPublish) => {
    const currentVersion = packageVersions.get(pkgToPublish)

    if (!currentVersion)
      return

    for (const field of INSTALL_DEPENDENCY_FIELDS) {
      const entries = sourcePkgJson[field]

      if (entries?.[pkgToPublish])
        entries[pkgToPublish] = `${currentVersion}-${CLI_NAME}-${versionPostfix}`
    }
  })

  if (source.pm?.name === 'pnpm' && source.hasWorkspaces) {
    // Flags to later pass to the logger to inform which actions happened
    let adjustedWorkspaceProtocol = false
    let adjustedDefaultCatalog = false
    let adjustedNamedCatalogs = false

    // Adjust 'workspace:' versions to 'latest'
    for (const field of INSTALL_DEPENDENCY_FIELDS) {
      const entries = sourcePkgJson[field]

      if (!entries)
        continue

      Object.entries(entries).forEach(([depName, depVersion]) => {
        if (depVersion.startsWith('workspace:')) {
          entries[depName] = 'latest'

          adjustedWorkspaceProtocol = true
        }
      })
    }

    // Read the pnpm-workspace.yaml file to check if catalogs are defined
    // If catalogs are defined, adjust 'catalog:' versions to versions defined in workspace

    const workspaceManifest = readWorkspaceManifest(source.path)
    const catalogs = getCatalogsFromWorkspaceManifest(workspaceManifest)

    // Adjust 'catalog:' and 'catalog:default' versions
    for (const field of INSTALL_DEPENDENCY_FIELDS) {
      const entries = sourcePkgJson[field]

      if (!entries)
        continue

      Object.entries(entries).forEach(([depName, depVersion]) => {
        if (depVersion === 'catalog:' || depVersion === 'catalog:default') {
          if (catalogs.default?.[depName]) {
            entries[depName] = `${catalogs.default[depName]}`

            adjustedDefaultCatalog = true
          }
        }
      })
    }

    // Adjust 'catalog:<name>' versions, if they exist
    for (const field of INSTALL_DEPENDENCY_FIELDS) {
      const entries = sourcePkgJson[field]

      if (!entries)
        continue

      Object.entries(entries).forEach(([depName, depVersion]) => {
        if (depVersion.startsWith('catalog:')) {
          const catalogName = depVersion.split(':')[1]
          if (catalogs[catalogName]?.[depName]) {
            entries[depName] = `${catalogs[catalogName][depName]}`

            adjustedNamedCatalogs = true
          }
        }
      })
    }

    // If any of the flags is true, log the adjusted features
    if (adjustedWorkspaceProtocol || adjustedDefaultCatalog || adjustedNamedCatalogs) {
      const listOfAdjustedFeatures = [
        adjustedWorkspaceProtocol ? 'workspace:' : '',
        adjustedDefaultCatalog ? 'catalog:default' : '',
        adjustedNamedCatalogs ? 'catalog:<name>' : '',
      ].filter(Boolean).join(', ')

      logger.debug(`Adjusted pnpm workspaces features for ${packageName}: ${listOfAdjustedFeatures}`)
    }
  }

  const tempSourcePkgJsonString = JSON.stringify(sourcePkgJson)

  const revertIgnorePackageJsonChanges = ignorePackageJsonChanges(packageName, [sourcePkgJsonString, tempSourcePkgJsonString])

  fs.outputFileSync(sourcePkgJsonPath, tempSourcePkgJsonString)

  return {
    newPackageVersion: sourcePkgJson.version,
    revertAdjustPackageJson: registerCleanupTask(() => {
      // Restore original package.json file
      fs.outputFileSync(sourcePkgJsonPath, sourcePkgJsonString)
      revertIgnorePackageJsonChanges()
    }),
  }
}
