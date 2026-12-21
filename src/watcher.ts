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

let numOfCopiedFiles = 0
const MAX_COPY_RETRIES = 3
const NO_PACKAGES_MESSAGE = 'No packages to watch. Add the package names of your source to the \`package.json\` of your destination and try again.'
export const WATCH_MODE_HINT = `Watching for changes. Stop with Ctrl+C or SIGTERM, or run "${CLI_NAME} --scan-once" to copy once and exit.`

function quit(code = 0) {
  prepareGracefulExit()

  logger.info(`Copied ${numOfCopiedFiles} files. Exiting...`)
  process.exit(code)
}

interface CopyPathArgs {
  oldPath: string
  newPath: string
  packageName: string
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
          file: relative(join('node_modules', args.packageName), newPath),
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

  function copyPath({ oldPath, newPath, packageName }: CopyPathArgs) {
    return new Promise<void>((resolve, reject) => {
      const args = {
        oldPath,
        newPath,
        packageName,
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

  let publishedWithVerdaccio = false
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
        publishedWithVerdaccio = true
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
      if (!scanOnce) {
        emitJsonEvent({
          event: 'error',
          error: {
            message: e instanceof Error
              ? e.message
              : String(e),
          },
        })
      }
    }

    if (scanOnce) {
      // Under --json, only report success when something was actually published. The exit code stays as before.
      if (failed || allPackagesToWatch.length === 0) {
        if (!failed && isJson)
          logger.error(NO_PACKAGES_MESSAGE)
        quit()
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

  let allCopies: Array<Promise<void>> = []
  const packagesToPublish: Set<string> = new Set()
  let isInitialScan = true
  let isPublishing = false
  const waitFor = new Set()
  let anyPackageNotInstalled = false
  let usedVerdaccio = publishedWithVerdaccio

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
            // TODO(feature): Handle case where dependency change happens (e.g. added or removed package) during 'watch' mode.
            // secco currently doesn't handle this case. It will only pick those changes up during its initial scan.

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

      const copy = copyPath({ oldPath: file, newPath: nodeModulesFilePath, packageName })
      // Nothing awaits copies after the initial scan. The failure is already logged, so keep watching instead of crashing on an unhandled rejection
      if (isReady)
        copy.catch(() => {})
      const localCopies = [copy]

      allCopies = allCopies.concat(localCopies)
    })
    .on('ready', async () => {
      try {
        // Wait for all async work to finish before attempting to publish & install
        await Promise.all(Array.from(waitFor))

        if (isInitialScan) {
          isInitialScan = false

          logger.debug(`Initial scan complete.`)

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

            packagesToPublish.clear()
            isPublishing = false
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

      // All files watched, quit once all files are copied and scanOnce is true
      Promise.all(allCopies)
        .then(() => {
          if (scanOnce) {
            finishScanOnce(usedVerdaccio ? 'verdaccio' : 'copy')
            return
          }
          isReady = true
          emitJsonEvent({
            event: 'ready',
            mode: usedVerdaccio ? 'verdaccio' : 'copy',
            packages: allPackagesToWatch,
            copiedFiles: numOfCopiedFiles,
          })
        })
        .catch((err: Error) => {
          // In watch mode keep running so later changes can still be copied
          logger.error('One or more file copies failed:', err)
          if (!scanOnce) {
            emitJsonEvent({
              event: 'error',
              error: { message: `One or more file copies failed: ${err.message}` },
            })
            isReady = true
            emitJsonEvent({
              event: 'ready',
              mode: usedVerdaccio ? 'verdaccio' : 'copy',
              packages: allPackagesToWatch,
              copiedFiles: numOfCopiedFiles,
            })
          }
          // The open watcher would otherwise keep a --scan-once run alive forever
          if (scanOnce)
            quit(1)
        })
    })
}
