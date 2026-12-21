import type { Destination, PackageNames, Source, WatcherOptions } from './types'
import process from 'node:process'
import chokidar from 'chokidar'
import { deleteAsync } from 'del'
import fs from 'fs-extra'
import { installDependencies } from 'nypm'
import { join, relative } from 'pathe'
import { CLI_NAME, DEFAULT_IGNORED, WATCH_EVENTS } from './constants'
import { checkDepsChanges } from './utils/check-deps-changes'
import { createFileCopier } from './utils/copy-file'
import { getPackageJson } from './utils/file'
import { getDependantPackages } from './utils/get-dependant-packages'
import { emitJsonEvent, isJsonOutput, setJsonResult } from './utils/json-output'
import { logger } from './utils/logger'
import { createPackageMatcher } from './utils/package-matcher'
import { setDefaultSpawnStdio } from './utils/promisified-spawn'
import { traversePkgDeps } from './utils/traverse-pkg-deps'
import { intersection, uniq } from './utils/underscore'
import { publishPackagesAndInstall } from './verdaccio'
import { prepareGracefulExit } from './verdaccio/cleanup-tasks'

const MAX_COPY_RETRIES = 3
const NO_PACKAGES_MESSAGE = 'No packages to watch. Add the package names of your source to the \`package.json\` of your destination and try again.'
export const WATCH_MODE_HINT = `Watching for changes. Stop with Ctrl+C or SIGTERM, or run "${CLI_NAME} --scan-once" to copy once and exit.`

interface CopyPathArgs {
  oldPath: string
  newPath: string
  packageName: string
  /** Path relative to the package root */
  packageFile: string
}

interface PrivateCopyPathArgs extends CopyPathArgs {
  resolve: (value: void | PromiseLike<void>) => void
  reject: (err: Error) => void
  retry?: number
}

export async function watcher(source: Source, destination: Destination, packages: PackageNames | undefined, options: WatcherOptions) {
  const { packageNamesToFilePath, packages: sourcePackages } = source
  const { packages: destinationPackages, hasWorkspaces: destinationHasWorkspaces } = destination
  const { verbose: isVerbose, scanOnce } = options
  let { forceVerdaccio } = options

  const isJson = isJsonOutput()
  // Under --json, stdout is reserved for the result, so verbose child output goes to stderr instead
  setDefaultSpawnStdio(isVerbose
    ? (isJson ? 'inherit-to-stderr' : 'inherit')
    : 'ignore')
  const silentInstall = !isVerbose || isJson

  // Current logic of copying files from source to destination doesn't work with workspaces (inside destination), so force verdaccio usage for now.
  // TODO: Implement file copying logic for workspaces in destination
  if (destinationHasWorkspaces && !forceVerdaccio) {
    forceVerdaccio = true
    logger.info('Workspaces detected in destination. Automatically enabling \`--force-verdaccio\` flag.')
  }

  let numOfCopiedFiles = 0
  function quit(code = 0) {
    prepareGracefulExit()

    logger.info(`Copied ${numOfCopiedFiles} files. Exiting...`)
    process.exit(code)
  }

  let afterPackageInstallation = false
  // Initial copies are summed up in the `ready` event, only later ones get their own event
  let isReady = false
  let queuedCopies: Array<PrivateCopyPathArgs> = []
  const copyFile = createFileCopier()

  function _copyPath(args: PrivateCopyPathArgs) {
    const { oldPath, newPath, resolve, reject, retry = 0 } = args

    copyFile(oldPath, newPath).then(() => {
      // TODO(feature): Handle case where copied file needs to be executable. Use fs.chmodSync(newPath, '0755') for that.

      numOfCopiedFiles += 1
      logger.log(`Copied \`${relative(source.path, oldPath)}\` to \`${newPath}\``)
      if (isReady) {
        emitJsonEvent({
          event: 'copied',
          package: args.packageName,
          file: args.packageFile,
        })
      }

      resolve()
    }, (err: Error) => {
      if (retry >= MAX_COPY_RETRIES) {
        logger.error(err)
        if (isReady) {
          emitJsonEvent({
            event: 'error',
            error: { message: `Failed to copy \`${relative(source.path, oldPath)}\`: ${err.message}` },
          })
        }
        reject(err)
      }
      else {
        setTimeout(_copyPath, 500 * 2 ** retry, { ...args, retry: retry + 1 })
      }
    })
  }

  function copyPath(copyArgs: CopyPathArgs) {
    return new Promise<void>((resolve, reject) => {
      const args = {
        ...copyArgs,
        resolve,
        reject,
      }

      if (afterPackageInstallation)
        _copyPath(args)
      else
        queuedCopies.push(args)
    })
  }

  function runQueuedCopies() {
    afterPackageInstallation = true

    queuedCopies.forEach(_copyPath)
    queuedCopies = []
  }

  /**
   * Cleanup stale JS artifacts/dist files from node_modules. They'll be copied over anyways. But don't delete nested node_modules files
   */
  async function clearStaleJsFileFromNodeModules() {
    const packagesToClear = queuedCopies.reduce<Set<string>>((acc, { packageName }) => {
      if (packageName)
        acc.add(packageName)

      return acc
    }, new Set())

    await Promise.all(
      [...packagesToClear].map(
        async packageToClear => await deleteAsync([
          `node_modules/${packageToClear}/**/*.{js,js.map}`,
          `!node_modules/${packageToClear}/node_modules/**/*.{js,js.map}`,
          `!node_modules/${packageToClear}/src/**/*.{js,js.map}`,
        ]),
      ),
    )
  }

  // Check the dependencies of the destination packages. They might depend on other packages inside the source location. If they do, we need to copy them over as well.
  const { seenPackages, depTree } = traversePkgDeps({
    packages: uniq(destinationPackages),
    sourcePackages,
    packageNamesToFilePath,
  })

  // If secco is run without the "packages" command, we need to copy all packages from the source location to the destination location
  const allPackagesToWatch = packages
    ? intersection(packages, seenPackages)
    : seenPackages

  const ignoredPackageJson: Map<string, Array<string>> = new Map()
  function ignorePackageJsonChanges(packageName: string, contentArray: Array<string>) {
    ignoredPackageJson.set(packageName, contentArray)

    return () => {
      ignoredPackageJson.delete(packageName)
    }
  }

  function finishScanOnce(mode: 'copy' | 'verdaccio') {
    setJsonResult({
      ok: true,
      mode,
      packages: allPackagesToWatch,
      copiedFiles: numOfCopiedFiles,
    })
    quit()
  }

  /**
   * In watch mode a failed publish or install doesn't stop secco, file changes are still copied
   */
  function emitInstallError(e: unknown) {
    emitJsonEvent({
      event: 'error',
      error: {
        message: e instanceof Error
          ? e.message
          : String(e),
        hint: `Fix the problem and restart ${CLI_NAME} to install again. Until then changed files are still copied.`,
      },
    })
  }

  let usedVerdaccio = false
  if (forceVerdaccio) {
    let failed = false

    try {
      logger.debug(`Running ${CLI_NAME} with --force-verdaccio flag. Packages to watch: ${allPackagesToWatch.join(', ')}`)

      if (allPackagesToWatch.length > 0) {
        await publishPackagesAndInstall({
          packagesToPublish: allPackagesToWatch,
          packageNamesToFilePath,
          ignorePackageJsonChanges,
          source,
          destination,
        })
        usedVerdaccio = true
      }
      else {
        // Use package manager inside destination repository to install dependencies
        logger.log('Installing dependencies from public npm registry...')
        await installDependencies({
          cwd: process.cwd(),
          silent: silentInstall,
        })
        logger.success('Installation complete')
      }
    }
    catch (e) {
      failed = true
      logger.error(e)
      if (!scanOnce)
        emitInstallError(e)
    }

    if (scanOnce) {
      // Under --json, only report success when something was actually published
      if (failed || allPackagesToWatch.length === 0) {
        if (!failed && isJson)
          logger.error(NO_PACKAGES_MESSAGE)
        quit(failed ? 1 : 0)
      }
      else {
        finishScanOnce('verdaccio')
      }
    }
  }

  if (allPackagesToWatch.length === 0) {
    logger.error(NO_PACKAGES_MESSAGE)
    return
  }

  // A map of package paths and their `files` array from package.json
  const sourcePackageFilesMap: Map<string, Array<string>> = new Map()
  for (const packageName of allPackagesToWatch) {
    const packagePath = packageNamesToFilePath.get(packageName)
    if (packagePath) {
      const pkgJson = getPackageJson(packagePath)
      if (pkgJson?.files && Array.isArray(pkgJson.files)) {
        sourcePackageFilesMap.set(packagePath, pkgJson.files)
      }
    }
  }

  const ignored = DEFAULT_IGNORED.concat(
    allPackagesToWatch.map(
      p => new RegExp(`${p}[\\/\\\\]src[\\/\\\\]`, 'i'),
    ),
  )
  const watchers = uniq(
    allPackagesToWatch
      .map(p => join(packageNamesToFilePath.get(p) as string))
      .filter(p => fs.existsSync(p)),
  )

  const allCopies: Array<Promise<void>> = []
  const packagesToPublish: Set<string> = new Set()
  let isInitialScan = true
  let isPublishing = false
  const waitFor = new Set()
  let anyPackageNotInstalled = false

  const matchPackage = createPackageMatcher(packageNamesToFilePath)

  // Scripts and agents waiting for secco to exit would otherwise hang without knowing why
  if (!scanOnce && !process.stdout.isTTY)
    process.stderr.write(`${WATCH_MODE_HINT}\n`)

  chokidar
    .watch(watchers, {
      ignored: [
        filePath => ignored.some(i => i.test(filePath)),
      ],
    })
    .on('all', async (event, file) => {
      if (!WATCH_EVENTS.includes(event))
        return

      const match = matchPackage(file)

      if (!match)
        return

      const { packageName, packagePath } = match

      const relativePackageFile = relative(packagePath, file)

      // If the package.json has a `files` field, only copy files that are included in that field
      const filesPatterns = sourcePackageFilesMap.get(packagePath)
      if (filesPatterns) {
        // Skip package.json check since we need it
        if (relativePackageFile !== 'package.json') {
          const isIncluded = filesPatterns.some((pattern) => {
            // Handle exact matches
            if (relativePackageFile === pattern) {
              return true
            }

            const normalizedPattern = pattern.endsWith('/')
              ? pattern.slice(0, -1)
              : pattern

            if (relativePackageFile.startsWith(`${normalizedPattern}/`)) {
              return true
            }

            // Handle glob patterns with wildcards
            if (pattern.includes('*')) {
              const regex = new RegExp(pattern.replace(/\*/g, '.*'))
              return regex.test(relativePackageFile)
            }

            return false
          })

          if (!isIncluded) {
            // Skip this file
            return
          }
        }
      }

      const nodeModulesFilePath = join(`./node_modules/${packageName}`, relativePackageFile)

      if (relativePackageFile === 'package.json') {
      // package.json files will change during publishing to adjust version of package and dependencies. Ignore those changes during publishing.
        if (isPublishing)
          return

        // Compare source dependencies with the ones in the destination package.json
        const didDependenciesChangePromise = checkDepsChanges({
          nodeModulesFilePath,
          packageName,
          sourcePackages,
          packageNamesToFilePath,
          isInitialScan,
          ignoredPackageJson,
        })

        if (isInitialScan) {
        // checkDepsChanges can do async GET requests to unpkg.com. We need to make sure that we wait for those requests before attempting to install the dependencies.
          waitFor.add(didDependenciesChangePromise)
        }

        const { didDepsChange, pkgNotInstalled } = await didDependenciesChangePromise

        if (pkgNotInstalled)
          anyPackageNotInstalled = true

        if (didDepsChange) {
          if (isInitialScan) {
            // Dependency changes are only installed during the initial scan. In watch mode secco asks for a restart instead.

            // At this stage secco knows which dependency changed. But now it needs to figure out which packages it needs to publish. If e.g. package-b changed (but package-a depends on it), then both package-a and package-b need to be published and installed.

            getDependantPackages({
              packageName,
              depTree,
            }).forEach((pkg) => {
              packagesToPublish.add(pkg)
            })
          }
          else {
            // The next run detects dependency changes by comparing against the package.json in node_modules. Copying it now would hide the change, so the new dependencies would never get installed.
            return
          }
        }
      }

      const copy = copyPath({
        oldPath: file,
        newPath: nodeModulesFilePath,
        packageName,
        packageFile: relativePackageFile,
      })
      // Only the initial copies are awaited. A later failure is already logged, so keep watching instead of crashing on an unhandled rejection
      copy.catch(() => {})
      if (!isReady)
        allCopies.push(copy)
    })
    .on('ready', async () => {
      try {
        // Wait for all async work to finish before attempting to publish & install
        await Promise.all(Array.from(waitFor))

        if (isInitialScan) {
          isInitialScan = false

          logger.debug(`Initial scan complete.`)

          try {
            if (packagesToPublish.size > 0) {
              isPublishing = true

              logger.debug(`Trying to publish: ${Array.from(packagesToPublish).join(', ')}`)

              await publishPackagesAndInstall({
                packagesToPublish: Array.from(packagesToPublish),
                packageNamesToFilePath,
                ignorePackageJsonChanges,
                source,
                destination,
              })

              usedVerdaccio = true
            }
            else if (anyPackageNotInstalled) {
              // Use package manager inside destination repository to install dependencies
              logger.log('Installing dependencies from public npm registry...')
              await installDependencies({
                cwd: process.cwd(),
                silent: silentInstall,
              })
              logger.success('Installation complete')
            }
          }
          catch (e) {
            if (scanOnce)
              throw e
            logger.error(e)
            emitInstallError(e)
          }
          finally {
            packagesToPublish.clear()
            isPublishing = false
          }

          await clearStaleJsFileFromNodeModules()
          runQueuedCopies()
        }
      }
      catch (e) {
        // Nothing awaits this callback, so the error would otherwise be an unhandled rejection: a raw stack trace, and a --json result without the message
        logger.error(e)
        quit(1)
        return
      }

      const mode = usedVerdaccio ? 'verdaccio' : 'copy'

      // Not awaited: copies retry with backoff, chokidar doesn't need to wait for them
      if (scanOnce) {
        Promise.all(allCopies)
          .then(() => finishScanOnce(mode))
          .catch((err: Error) => {
            logger.error('One or more file copies failed:', err)
            // The open watcher would otherwise keep a --scan-once run alive forever
            quit(1)
          })
      }
      else {
        void settleInitialCopies().then(failures => markReady(mode, failures))
      }
    })

  function markReady(mode: 'copy' | 'verdaccio', failures: Array<Error>) {
    if (failures.length > 0) {
      logger.error('One or more file copies failed:', failures[0])
      // Keep running so later changes can still be copied
      emitJsonEvent({
        event: 'error',
        error: { message: `${failures.length} file ${failures.length === 1
          ? 'copy'
          : 'copies'} failed: ${failures[0].message}` },
      })
    }

    isReady = true
    emitJsonEvent({
      event: 'ready',
      mode,
      packages: allPackagesToWatch,
      copiedFiles: numOfCopiedFiles,
    })
  }

  /**
   * Wait until every initial copy is done, including retries and copies queued while waiting, so `ready` really means the destination is up to date
   */
  async function settleInitialCopies() {
    const failures: Array<Error> = []
    let settled = 0
    while (settled < allCopies.length) {
      const batch = allCopies.slice(settled)
      settled = allCopies.length
      for (const result of await Promise.allSettled(batch)) {
        if (result.status === 'rejected')
          failures.push(result.reason as Error)
      }
    }
    return failures
  }
}
