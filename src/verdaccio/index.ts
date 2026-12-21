import type { Server } from 'node:http'
import type { Destination, PackageNamesToFilePath, Source } from '../types'
import { randomUUID } from 'node:crypto'
import { availableParallelism } from 'node:os'
import process from 'node:process'
import { customAlphabet } from 'nanoid/non-secure'
import { CLI_NAME } from '../constants'
import { readPackageVersions } from '../utils/adjust-package-json'
import { createTempNpmRc } from '../utils/create-temp-npm-rc'
import { isJsonOutput } from '../utils/json-output'
import { logger } from '../utils/logger'
import { mapConcurrent } from '../utils/map-concurrent'
import { intersection } from '../utils/underscore'
import { isSupportedPackageManager } from './add-dependencies'
import { registerCleanupTask } from './cleanup-tasks'
import { installPackages } from './install-packages'
import { publishPackage } from './publish-package'
import { resetStorage } from './reset-storage'
import { REGISTRY_URL, VERDACCIO_CONFIG } from './verdaccio-config'

const nanoid = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 4)

// Each publish is an `npm publish` child process that mostly waits on its own startup, so a few of them can run side by side
const PUBLISH_CONCURRENCY = Math.min(8, availableParallelism())

// Track Verdaccio server state
let verdaccioServer: Server | null = null
let verdaccioStartupPromise: Promise<Server> | null = null
let cleanupRegistered = false
let authToken: string | null = null

async function startVerdaccio() {
  // If server is already running, return immediately
  if (verdaccioServer) {
    logger.debug('[Verdaccio] Using existing server')
    return verdaccioServer
  }

  // If server is starting, wait for the existing startup promise
  if (verdaccioStartupPromise) {
    logger.debug('[Verdaccio] Waiting for server to start...')
    return verdaccioStartupPromise
  }

  let resolved = false

  logger.log('[Verdaccio] Starting server...')
  logger.debug(`[Verdaccio] Port: ${VERDACCIO_CONFIG.port}`)

  // Reset Verdaccio storage only on first start
  resetStorage(VERDACCIO_CONFIG.storage as string)

  // Loaded on demand: importing Verdaccio takes ~300ms, which every other command would pay for
  const { runServer } = await import('verdaccio')

  verdaccioStartupPromise = Promise.race([
    new Promise<Server>((resolve) => {
      // Under --json stdout is reserved for the result. Verdaccio's "file" logger hands its path to sonic-boom, which also accepts a file descriptor, so fd 2 sends its logs to stderr
      const config: typeof VERDACCIO_CONFIG = isJsonOutput()
        ? {
            ...VERDACCIO_CONFIG,
            // Verdaccio types the path as a string, but its logger also accepts a file descriptor
            log: { ...VERDACCIO_CONFIG.log, type: 'file', path: 2 as unknown as string },
          }
        : VERDACCIO_CONFIG
      runServer(config).then((app: Server) => {
        app.listen(VERDACCIO_CONFIG.port, () => {
          logger.log('[Verdaccio] Started successfully!')
          verdaccioServer = app
          resolved = true

          // Register cleanup task only once when server starts
          if (!cleanupRegistered) {
            registerCleanupTask(() => {
              stopVerdaccio()
            })
            cleanupRegistered = true
          }

          resolve(app)
        })
      })
    }),
    new Promise<never>((_, reject) => {
      setTimeout(() => {
        if (!resolved) {
          resolved = true
          reject(new Error('[Verdaccio] TIMEOUT - Verdaccio didn\'t start within 10s'))
        }
      }, 10000)
    }),
  ])

  try {
    const server = await verdaccioStartupPromise

    return server
  }
  catch (err) {
    verdaccioStartupPromise = null
    verdaccioServer = null
    throw err
  }
}

function stopVerdaccio() {
  if (verdaccioServer) {
    logger.debug('[Verdaccio] Stopping server...')
    verdaccioServer.close()
    verdaccioServer = null
  }
  verdaccioStartupPromise = null
  cleanupRegistered = false
  authToken = null
}

/**
 * Verdaccio only accepts auth tokens it issued itself, but npm & co. refuse to publish without one. So register a throwaway user on the local registry and use its token for publishing.
 */
async function getAuthToken() {
  if (authToken)
    return authToken

  const name = `${CLI_NAME}-${nanoid()}`
  const res = await fetch(`${REGISTRY_URL}/-/user/org.couchdb.user:${name}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name,
      password: randomUUID(),
    }),
  })

  if (!res.ok)
    throw new Error(`[Verdaccio] Failed to create user for publishing (${res.status})`)

  const { token } = await res.json() as { token: string }
  authToken = token

  return authToken
}

export type PublishPackageArgs = Omit<PublishPackagesAndInstallArgs, 'destination'> & {
  packageName: string
  versionPostfix: string
  packageVersions: Map<string, string>
}

export type AdjustPackageJsonArgs = PublishPackageArgs & {
  sourcePkgJsonPath: string
}

export interface PublishPackagesAndInstallArgs {
  packagesToPublish: Array<string>
  packageNamesToFilePath: PackageNamesToFilePath
  ignorePackageJsonChanges: (packageName: string, contentArray: Array<string>) => () => void
  source: Source
  destination: Destination
}

export async function publishPackagesAndInstall({ packageNamesToFilePath, ignorePackageJsonChanges, packagesToPublish, source, destination }: PublishPackagesAndInstallArgs) {
  // Check before publishing anything, so an unsupported destination doesn't leave half-adjusted manifests behind
  if (!isSupportedPackageManager(destination.pm)) {
    logger.fatal(`${CLI_NAME} can't install packages with ${destination.pm.name}. Installing through the local registry supports npm, pnpm, Yarn and Bun.`)
    process.exit(1)
  }

  await startVerdaccio()
  const authToken = await getAuthToken()

  const versionPostfix = `${Date.now()}-${nanoid()}`
  const packageVersions = readPackageVersions(packagesToPublish, packageNamesToFilePath)
  const packagePaths = packagesToPublish.flatMap(packageName => packageNamesToFilePath.get(packageName) ?? [])
  const revertCreateTempNpmRc = createTempNpmRc({ packagePaths, sourcePath: source.path, authToken })

  let publishedVersions: Array<string>
  try {
    publishedVersions = await mapConcurrent(packagesToPublish, PUBLISH_CONCURRENCY, packageName => publishPackage({
      packageName,
      packagesToPublish,
      packageNamesToFilePath,
      packageVersions,
      versionPostfix,
      ignorePackageJsonChanges,
      source,
    }))
  }
  finally {
    revertCreateTempNpmRc()
  }

  const newlyPublishedPackageVersions: Record<string, string> = Object.fromEntries(
    packagesToPublish.map((packageName, index) => [packageName, publishedVersions[index]]),
  )

  const packagesToInstall = intersection(packagesToPublish, destination.packages)

  await installPackages({
    packagesToInstall,
    newlyPublishedPackageVersions,
    destination,
  })
}
