/* eslint-disable ts/no-unsafe-function-type */
import type { Destination, Source, WatcherOptions } from '../types'
import chokidar from 'chokidar'

// Import mocked modules
import { deleteAsync } from 'del'
import fs from 'fs-extra'
import { installDependencies } from 'nypm'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkDepsChanges } from '../utils/check-deps-changes'
import { getPackageJson } from '../utils/file'
import { getDependantPackages } from '../utils/get-dependant-packages'
import { emitJsonEvent, isJsonOutput, setJsonResult } from '../utils/json-output'
import { logger } from '../utils/logger'
import { traversePkgDeps } from '../utils/traverse-pkg-deps'
import { publishPackagesAndInstall } from '../verdaccio'
import { WATCH_MODE_HINT, watcher } from '../watcher'

// Mock all external dependencies first
vi.mock('chokidar')
vi.mock('fs-extra')
vi.mock('del')
vi.mock('nypm')
vi.mock('../utils/logger')
vi.mock('../utils/promisified-spawn')
vi.mock('../utils/check-deps-changes')
vi.mock('../utils/file')
vi.mock('../utils/get-dependant-packages')
vi.mock('../utils/traverse-pkg-deps')
vi.mock('../verdaccio')
vi.mock('../utils/json-output', async importOriginal => ({
  ...await importOriginal<typeof import('../utils/json-output')>(),
  setJsonResult: vi.fn(),
  emitJsonEvent: vi.fn(),
  isJsonOutput: vi.fn(() => false),
}))

const { copyFileMock } = vi.hoisted(() => ({
  copyFileMock: vi.fn<(oldPath: string, newPath: string) => Promise<void>>(),
}))
vi.mock('../utils/copy-file', () => ({
  createFileCopier: () => copyFileMock,
}))

// Create mock for chokidar
const mockChokidarInstance = {
  on: vi.fn().mockReturnThis(),
}

// Setup mocks
vi.mocked(chokidar.watch).mockReturnValue(mockChokidarInstance as any)
copyFileMock.mockImplementation(async () => {})
vi.mocked(fs.existsSync).mockReturnValue(true)
vi.mocked(deleteAsync).mockResolvedValue([])
vi.mocked(installDependencies).mockResolvedValue({} as any)
vi.mocked(checkDepsChanges).mockResolvedValue({ didDepsChange: false, pkgNotInstalled: false })
vi.mocked(getPackageJson).mockReturnValue(undefined)
vi.mocked(getDependantPackages).mockReturnValue(new Set())
vi.mocked(traversePkgDeps).mockReturnValue({
  seenPackages: ['package-a'],
  depTree: {},
})
vi.mocked(publishPackagesAndInstall).mockResolvedValue()

// Mock process.exit
vi.spyOn(process, 'exit').mockImplementation((() => {
  // Don't throw for tests that expect process.exit
}) as any)

describe('watcher', () => {
  let mockSource: Source
  let mockDestination: Destination
  let mockOptions: WatcherOptions

  beforeEach(() => {
    vi.clearAllMocks()

    // Setup basic mocks
    mockSource = {
      path: '/source',
      hasWorkspaces: false,
      packages: ['package-a', 'package-b'],
      packageNamesToFilePath: new Map([
        ['package-a', '/source/packages/package-a'],
        ['package-b', '/source/packages/package-b'],
      ]),
      pm: undefined,
    }

    mockDestination = {
      hasWorkspaces: false,
      packages: ['package-a'],
      absolutePathsForDestinationPackages: new Set(['/dest/node_modules/package-a']),
      pm: { name: 'npm' } as any,
    }

    mockOptions = {
      verbose: false,
      scanOnce: false,
      forceVerdaccio: false,
    }
  })

  describe('watcher initialization', () => {
    it('should set default spawn stdio based on verbose flag', async () => {
      const { setDefaultSpawnStdio } = await import('../utils/promisified-spawn')

      // Test with verbose = false
      await watcher(mockSource, mockDestination, undefined, mockOptions)
      expect(setDefaultSpawnStdio).toHaveBeenCalledWith('ignore')

      // Test with verbose = true
      vi.clearAllMocks()
      await watcher(mockSource, mockDestination, undefined, { ...mockOptions, verbose: true })
      expect(setDefaultSpawnStdio).toHaveBeenCalledWith('inherit')
    })

    describe('non-TTY watch mode hint', () => {
      const originalIsTTY = process.stdout.isTTY
      let stderrWrite: ReturnType<typeof vi.spyOn>

      beforeEach(() => {
        stderrWrite = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
      })

      afterEach(() => {
        stderrWrite.mockRestore()
        process.stdout.isTTY = originalIsTTY
      })

      it('should explain how to exit when watch mode starts without a terminal', async () => {
        process.stdout.isTTY = false
        await watcher(mockSource, mockDestination, undefined, mockOptions)
        expect(stderrWrite).toHaveBeenCalledWith(`${WATCH_MODE_HINT}\n`)
      })

      it('should not print the hint in a terminal', async () => {
        process.stdout.isTTY = true
        await watcher(mockSource, mockDestination, undefined, mockOptions)
        expect(stderrWrite).not.toHaveBeenCalled()
      })

      it('should not print the hint with --scan-once', async () => {
        process.stdout.isTTY = false
        await watcher(mockSource, mockDestination, undefined, { ...mockOptions, scanOnce: true })
        expect(stderrWrite).not.toHaveBeenCalled()
      })
    })

    it('should force verdaccio when destination has workspaces', async () => {
      const { logger } = await import('../utils/logger')
      const destinationWithWorkspaces = { ...mockDestination, hasWorkspaces: true }

      await watcher(mockSource, destinationWithWorkspaces, undefined, { ...mockOptions, forceVerdaccio: false })

      expect(logger.info).toHaveBeenCalledWith('Workspaces detected in destination. Automatically enabling `--force-verdaccio` flag.')
    })

    it('should exit early when no packages to watch', async () => {
      const { logger } = await import('../utils/logger')
      const { traversePkgDeps } = await import('../utils/traverse-pkg-deps')

      // Mock traversePkgDeps to return empty packages
      vi.mocked(traversePkgDeps).mockReturnValueOnce({
        seenPackages: [],
        depTree: {},
      })

      await watcher(mockSource, mockDestination, undefined, mockOptions)

      expect(logger.error).toHaveBeenCalledWith('No packages to watch. Add the package names of your source to the `package.json` of your destination and try again.')
    })
  })

  describe('verdaccio mode', () => {
    it('should publish and install packages when forceVerdaccio is true', async () => {
      const { publishPackagesAndInstall } = await import('../verdaccio')

      await watcher(mockSource, mockDestination, undefined, { ...mockOptions, forceVerdaccio: true })

      expect(publishPackagesAndInstall).toHaveBeenCalledWith({
        packagesToPublish: ['package-a'],
        packageNamesToFilePath: mockSource.packageNamesToFilePath,
        ignorePackageJsonChanges: expect.any(Function),
        source: mockSource,
        destination: mockDestination,
      })
    })

    it('should install from npm when no packages to watch with forceVerdaccio', async () => {
      const { installDependencies } = await import('nypm')
      const { traversePkgDeps } = await import('../utils/traverse-pkg-deps')

      // Mock no packages to watch
      vi.mocked(traversePkgDeps).mockReturnValueOnce({
        seenPackages: [],
        depTree: {},
      })

      await watcher(mockSource, mockDestination, undefined, { ...mockOptions, forceVerdaccio: true })

      expect(installDependencies).toHaveBeenCalledWith({
        cwd: process.cwd(),
        silent: true,
      })
    })

    it('should exit after scanOnce in verdaccio mode', async () => {
      await watcher(mockSource, mockDestination, undefined, {
        ...mockOptions,
        forceVerdaccio: true,
        scanOnce: true,
      })

      // Process.exit should have been called
      expect(process.exit).toHaveBeenCalledWith(0)
      expect(setJsonResult).toHaveBeenCalledWith(expect.objectContaining({
        ok: true,
        mode: 'verdaccio',
        packages: ['package-a'],
      }))
    })

    it('should not record a success result when publishing fails', async () => {
      vi.mocked(publishPackagesAndInstall).mockRejectedValueOnce(new Error('Registry timeout'))

      await watcher(mockSource, mockDestination, undefined, {
        ...mockOptions,
        forceVerdaccio: true,
        scanOnce: true,
      })

      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ message: 'Registry timeout' }))
      expect(process.exit).toHaveBeenCalledWith(1)
      expect(setJsonResult).not.toHaveBeenCalled()
    })

    it('should not record a success result when there is nothing to publish', async () => {
      vi.mocked(traversePkgDeps).mockReturnValueOnce({
        seenPackages: [],
        depTree: {},
      })

      await watcher(mockSource, mockDestination, undefined, {
        ...mockOptions,
        forceVerdaccio: true,
        scanOnce: true,
      })

      expect(installDependencies).toHaveBeenCalled()
      expect(process.exit).toHaveBeenCalledWith(0)
      expect(setJsonResult).not.toHaveBeenCalled()
    })

    it('should report the missing packages as the JSON error under --json', async () => {
      vi.mocked(isJsonOutput).mockReturnValueOnce(true)
      vi.mocked(traversePkgDeps).mockReturnValueOnce({
        seenPackages: [],
        depTree: {},
      })

      await watcher(mockSource, mockDestination, undefined, {
        ...mockOptions,
        forceVerdaccio: true,
        scanOnce: true,
      })

      // The JSON error is built at exit, so the message must be logged before it (process.exit is mocked, so later logs still run here)
      const errorCall = vi.mocked(logger.error).mock.calls.findIndex(([msg]) => String(msg).includes('No packages to watch'))
      expect(errorCall).toBeGreaterThanOrEqual(0)
      expect(vi.mocked(logger.error).mock.invocationCallOrder[errorCall]).toBeLessThan(vi.mocked(process.exit).mock.invocationCallOrder[0])
      expect(setJsonResult).not.toHaveBeenCalled()
    })
  })

  describe('file watcher events', () => {
    let chokidarCallbacks: Record<string, Function>

    beforeEach(() => {
      // Capture chokidar event callbacks
      chokidarCallbacks = {}
      mockChokidarInstance.on.mockImplementation((event: string, callback: Function) => {
        chokidarCallbacks[event] = callback
        return mockChokidarInstance
      })
    })

    it('should only respond to change and add events', async () => {
      await watcher(mockSource, mockDestination, undefined, mockOptions)

      // Trigger various events
      await chokidarCallbacks.all('unlink', '/source/packages/package-a/file.js')
      await chokidarCallbacks.all('addDir', '/source/packages/package-a/dir')

      // These should not trigger any file operations
      expect(copyFileMock).not.toHaveBeenCalled()
    })

    it('should correctly match file to package name', async () => {
      await watcher(mockSource, mockDestination, undefined, mockOptions)

      // Wait for ready event
      await chokidarCallbacks.ready()

      // Trigger a valid file change
      await chokidarCallbacks.all('change', '/source/packages/package-a/index.js')

      // Should copy the file
      expect(copyFileMock).toHaveBeenCalledWith(
        '/source/packages/package-a/index.js',
        'node_modules/package-a/index.js',
      )
    })

    it('should log the error and exit 1 when the initial scan work fails', async () => {
      vi.mocked(deleteAsync).mockRejectedValueOnce(new Error('EACCES: permission denied'))

      await watcher(mockSource, mockDestination, undefined, { ...mockOptions, scanOnce: true })
      // A file seen during the initial scan makes the ready callback clear stale files for its package
      await chokidarCallbacks.all('add', '/source/packages/package-a/index.js')
      await expect(chokidarCallbacks.ready()).resolves.toBeUndefined()

      // Logged before exiting, so the --json error carries the message
      const errorCall = vi.mocked(logger.error).mock.calls.findIndex(([err]) => err instanceof Error && err.message.includes('EACCES'))
      expect(errorCall).toBeGreaterThanOrEqual(0)
      expect(vi.mocked(logger.error).mock.invocationCallOrder[errorCall]).toBeLessThan(vi.mocked(process.exit).mock.invocationCallOrder[0])
      expect(process.exit).toHaveBeenCalledWith(1)
      expect(setJsonResult).not.toHaveBeenCalled()
    })

    it('should skip files not matching any package', async () => {
      await watcher(mockSource, mockDestination, undefined, mockOptions)

      // Trigger a file change outside of any package
      await chokidarCallbacks.all('change', '/source/some-other-file.js')

      // Should not copy the file
      expect(copyFileMock).not.toHaveBeenCalled()
    })

    it('should respect package.json files field patterns', async () => {
      const { getPackageJson } = await import('../utils/file')

      // Mock package.json with files field
      vi.mocked(getPackageJson).mockReturnValueOnce({
        name: 'package-a',
        files: ['lib', '*.js', 'dist/'],
      })

      await watcher(mockSource, mockDestination, undefined, mockOptions)
      await chokidarCallbacks.ready()

      // File in lib directory - should copy
      await chokidarCallbacks.all('change', '/source/packages/package-a/lib/index.js')
      expect(copyFileMock).toHaveBeenCalledTimes(1)

      // JS file in root - should copy
      await chokidarCallbacks.all('change', '/source/packages/package-a/index.js')
      expect(copyFileMock).toHaveBeenCalledTimes(2)

      // File in dist directory - should copy
      await chokidarCallbacks.all('change', '/source/packages/package-a/dist/index.js')
      expect(copyFileMock).toHaveBeenCalledTimes(3)

      // File not matching pattern - should NOT copy
      await chokidarCallbacks.all('change', '/source/packages/package-a/src/other.ts')
      expect(copyFileMock).toHaveBeenCalledTimes(3)
    })

    it('should handle dist/ pattern correctly', async () => {
      const { getPackageJson } = await import('../utils/file')

      // Mock package.json with only dist/ pattern to isolate the bug
      vi.mocked(getPackageJson).mockReturnValueOnce({
        name: 'package-a',
        files: ['dist/'],
      })

      await watcher(mockSource, mockDestination, undefined, mockOptions)
      await chokidarCallbacks.ready()

      await chokidarCallbacks.all('change', '/source/packages/package-a/dist/index.js')

      expect(copyFileMock).toHaveBeenCalledTimes(1)
    })

    it('should always include package.json regardless of files field', async () => {
      const { getPackageJson } = await import('../utils/file')

      // Mock package.json with restrictive files field
      vi.mocked(getPackageJson).mockReturnValueOnce({
        name: 'package-a',
        files: ['lib'],
      })

      await watcher(mockSource, mockDestination, undefined, mockOptions)
      await chokidarCallbacks.ready()

      // package.json should always be copied
      await chokidarCallbacks.all('change', '/source/packages/package-a/package.json')

      // checkDepsChanges should be called for package.json
      const { checkDepsChanges } = await import('../utils/check-deps-changes')
      expect(checkDepsChanges).toHaveBeenCalledWith({
        nodeModulesFilePath: 'node_modules/package-a/package.json',
        packageName: 'package-a',
        sourcePackages: mockSource.packages,
        packageNamesToFilePath: mockSource.packageNamesToFilePath,
        isInitialScan: false,
        ignoredPackageJson: expect.any(Map),
      })
    })
  })

  describe('file copying functionality', () => {
    let chokidarCallbacks: Record<string, Function>

    beforeEach(() => {
      vi.useFakeTimers()

      // Capture chokidar event callbacks
      chokidarCallbacks = {}
      mockChokidarInstance.on.mockImplementation((event: string, callback: Function) => {
        chokidarCallbacks[event] = callback
        return mockChokidarInstance
      })

      // Reset the file copy mock to succeed by default
      copyFileMock.mockImplementation(async () => {})
    })

    afterEach(() => {
      vi.clearAllTimers()
      vi.useRealTimers()
      // Reset the file copy to succeed to avoid lingering failures
      copyFileMock.mockImplementation(async () => {})
    })

    it('should retry file copy on failure with exponential backoff', async () => {
      const { logger } = await import('../utils/logger')
      let copyAttempts = 0

      // Mock the file copy to fail first 2 times, then succeed
      copyFileMock.mockImplementation(async () => {
        copyAttempts++
        if (copyAttempts <= 2)
          throw new Error('Copy failed')
      })

      await watcher(mockSource, mockDestination, undefined, mockOptions)
      const readyPromise = chokidarCallbacks.ready()

      // Trigger file change
      await chokidarCallbacks.all('change', '/source/packages/package-a/index.js')

      // Wait for initial scan and queue processing
      await readyPromise

      // First attempt should fail
      expect(copyAttempts).toBe(1)

      // Wait for first retry (500ms)
      await vi.advanceTimersByTimeAsync(500)
      expect(copyAttempts).toBe(2)

      // Wait for second retry (1000ms)
      await vi.advanceTimersByTimeAsync(1000)
      expect(copyAttempts).toBe(3)

      // Should log success
      expect(logger.log).toHaveBeenCalledWith(
        expect.stringContaining('Copied `packages/package-a/index.js`'),
      )
    })

    it('should fail after MAX_COPY_RETRIES attempts', async () => {
      const { logger } = await import('../utils/logger')

      // Track attempts for a specific file
      const attemptsByFile = new Map<string, number>()
      const maxRetries = 3

      // Mock the file copy to fail exactly MAX_COPY_RETRIES times per file
      copyFileMock.mockImplementation(async (src: string) => {
        const attempts = (attemptsByFile.get(src) || 0) + 1
        attemptsByFile.set(src, attempts)

        if (attempts <= maxRetries) {
          // Fail for the first 3 attempts
          throw new Error(`Copy failed attempt ${attempts}`)
        }
        else if (attempts === maxRetries + 1) {
          // Final attempt should also fail to trigger the error log
          throw new Error(`Copy failed final attempt`)
        }
      })

      await watcher(mockSource, mockDestination, undefined, mockOptions)

      // Trigger file change
      await chokidarCallbacks.all('change', '/source/packages/package-a/index.js')

      // Wait for ready to run queued copies
      await chokidarCallbacks.ready()

      // Advance through all retries
      await vi.advanceTimersByTimeAsync(500) // First retry
      await vi.advanceTimersByTimeAsync(1000) // Second retry
      await vi.advanceTimersByTimeAsync(2000) // Third retry

      // Should have attempted exactly MAX_COPY_RETRIES + 1 times
      const filePath = '/source/packages/package-a/index.js'
      expect(attemptsByFile.get(filePath)).toBe(maxRetries + 1)

      // Should log error after max retries
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Copy failed final attempt',
        }),
      )

      // Wait a bit more for the Promise.all catch handler
      await vi.advanceTimersByTimeAsync(100)

      // Should also log the Promise.all error
      expect(logger.error).toHaveBeenCalledWith(
        'One or more file copies failed:',
        expect.objectContaining({
          message: 'Copy failed final attempt',
        }),
      )
    })
  })

  describe('queue management', () => {
    let chokidarCallbacks: Record<string, Function>

    beforeEach(() => {
      // Capture chokidar event callbacks
      chokidarCallbacks = {}
      mockChokidarInstance.on.mockImplementation((event: string, callback: Function) => {
        chokidarCallbacks[event] = callback
        return mockChokidarInstance
      })
    })

    it('should queue copies before package installation and process after ready', async () => {
      await watcher(mockSource, mockDestination, undefined, mockOptions)

      // Trigger file changes before ready event
      await chokidarCallbacks.all('change', '/source/packages/package-a/file1.js')
      await chokidarCallbacks.all('change', '/source/packages/package-a/file2.js')

      // Files should NOT be copied yet
      expect(copyFileMock).not.toHaveBeenCalled()

      // Trigger ready event
      await chokidarCallbacks.ready()

      // Now files should be copied
      expect(copyFileMock).toHaveBeenCalledTimes(2)
    })

    it('should clear stale JS files from node_modules', async () => {
      await watcher(mockSource, mockDestination, undefined, mockOptions)

      // Trigger file changes
      await chokidarCallbacks.all('change', '/source/packages/package-a/index.js')

      // Trigger ready event
      await chokidarCallbacks.ready()

      // Should have called deleteAsync with correct patterns
      expect(deleteAsync).toHaveBeenCalledWith([
        'node_modules/package-a/**/*.{js,js.map}',
        '!node_modules/package-a/node_modules/**/*.{js,js.map}',
        '!node_modules/package-a/src/**/*.{js,js.map}',
      ])
    })
  })

  describe('chokidar ready event', () => {
    let chokidarCallbacks: Record<string, Function>

    beforeEach(() => {
      // Capture chokidar event callbacks
      chokidarCallbacks = {}
      mockChokidarInstance.on.mockImplementation((event: string, callback: Function) => {
        chokidarCallbacks[event] = callback
        return mockChokidarInstance
      })
    })

    it('should publish packages if dependency changes detected', async () => {
      // Mock dependency changes
      vi.mocked(checkDepsChanges).mockResolvedValueOnce({
        didDepsChange: true,
        pkgNotInstalled: false,
      })

      // Mock getDependantPackages to return dependent packages
      vi.mocked(getDependantPackages).mockReturnValueOnce(new Set(['package-a', 'package-b']))

      await watcher(mockSource, mockDestination, undefined, mockOptions)

      // Trigger package.json change
      await chokidarCallbacks.all('change', '/source/packages/package-a/package.json')

      // Trigger ready event
      await chokidarCallbacks.ready()

      // Should publish packages
      expect(publishPackagesAndInstall).toHaveBeenCalledWith({
        packagesToPublish: expect.arrayContaining(['package-a', 'package-b']),
        packageNamesToFilePath: mockSource.packageNamesToFilePath,
        ignorePackageJsonChanges: expect.any(Function),
        source: mockSource,
        destination: mockDestination,
      })
    })

    it('should install packages if any were not installed', async () => {
      // Mock package not installed
      vi.mocked(checkDepsChanges).mockResolvedValueOnce({
        didDepsChange: false,
        pkgNotInstalled: true,
      })

      await watcher(mockSource, mockDestination, undefined, mockOptions)

      // Trigger package.json change
      await chokidarCallbacks.all('change', '/source/packages/package-a/package.json')

      // Trigger ready event
      await chokidarCallbacks.ready()

      // Should install dependencies
      expect(installDependencies).toHaveBeenCalledWith({
        cwd: process.cwd(),
        silent: true,
      })
    })

    it('should not copy package.json when dependencies changed after the initial scan', async () => {
      await watcher(mockSource, mockDestination, undefined, mockOptions)
      await chokidarCallbacks.ready()

      vi.mocked(checkDepsChanges).mockResolvedValueOnce({
        didDepsChange: true,
        pkgNotInstalled: false,
      })

      await chokidarCallbacks.all('change', '/source/packages/package-a/package.json')

      expect(checkDepsChanges).toHaveBeenCalledWith(expect.objectContaining({ isInitialScan: false }))
      expect(copyFileMock).not.toHaveBeenCalledWith('/source/packages/package-a/package.json', expect.anything())
      expect(publishPackagesAndInstall).not.toHaveBeenCalled()
    })

    it('should copy package.json when dependencies did not change after the initial scan', async () => {
      await watcher(mockSource, mockDestination, undefined, mockOptions)
      await chokidarCallbacks.ready()

      await chokidarCallbacks.all('change', '/source/packages/package-a/package.json')

      expect(copyFileMock).toHaveBeenCalledWith(
        '/source/packages/package-a/package.json',
        'node_modules/package-a/package.json',
      )
    })

    it('should exit if scanOnce is true after all copies complete', async () => {
      // Reset the file copy to succeed immediately
      copyFileMock.mockImplementation(async () => {})

      // Set scanOnce option
      const scanOnceOptions = { ...mockOptions, scanOnce: true }

      // Start watcher
      await watcher(mockSource, mockDestination, undefined, scanOnceOptions)

      // Trigger a file change
      await chokidarCallbacks.all('change', '/source/packages/package-a/index.js')

      // Trigger ready event - this starts processing copies
      await chokidarCallbacks.ready()

      // Allow the promise chain to resolve
      await new Promise(resolve => setImmediate(resolve))

      // Verify process.exit was called
      expect(process.exit).toHaveBeenCalledWith(0)
    })
  })

  describe('edge cases and error handling', () => {
    it('should handle missing package paths gracefully', async () => {
      // Create a source with a package that has no file path
      const sourceWithMissingPath = {
        ...mockSource,
        packageNamesToFilePath: new Map([
          ['package-a', '/source/packages/package-a'],
          // package-b is in packages list but not in the map
        ]),
      }

      // Should not throw and should only watch existing packages
      await expect(
        watcher(sourceWithMissingPath, mockDestination, undefined, mockOptions),
      ).resolves.not.toThrow()
    })

    it('should skip non-existent package directories', async () => {
      // Mock existsSync to return false for one package
      vi.mocked(fs.existsSync).mockImplementation((path: any) => {
        if (path.includes('package-b')) {
          return false
        }
        return true
      })

      await watcher(mockSource, mockDestination, undefined, mockOptions)

      // Should only watch existing directories
      expect(chokidar.watch).toHaveBeenCalledWith(
        expect.arrayContaining(['/source/packages/package-a']),
        expect.any(Object),
      )
    })

    it('should handle malformed package.json files', async () => {
      // Mock getPackageJson to throw for one call
      vi.mocked(getPackageJson)
        .mockReturnValueOnce(undefined) // First call returns undefined
        .mockReturnValueOnce({
          name: 'package-b',
          files: ['lib'],
        }) // Second call is valid

      // Should not throw
      await expect(
        watcher(mockSource, mockDestination, undefined, mockOptions),
      ).resolves.not.toThrow()
    })
  })

  describe('error recovery', () => {
    it('should continue processing other files when one file copy fails', async () => {
      vi.useFakeTimers()

      try {
        vi.mocked(getPackageJson).mockReset().mockReturnValue(undefined)
        vi.mocked(fs.existsSync).mockReset().mockReturnValue(true)
        // file1 always fails, file2 succeeds
        copyFileMock.mockImplementation(async (src: string) => {
          if (src.endsWith('file1.js'))
            throw new Error('Copy failed')
        })

        await watcher(mockSource, mockDestination, undefined, mockOptions)

        const chokidarCallbacks: Record<string, Function> = {}
        mockChokidarInstance.on.mock.calls.forEach(([event, callback]) => {
          chokidarCallbacks[event] = callback
        })

        await chokidarCallbacks.all('change', '/source/packages/package-a/file1.js')
        await chokidarCallbacks.all('change', '/source/packages/package-a/file2.js')
        await chokidarCallbacks.ready()
        await vi.runAllTimersAsync()

        expect(logger.log).toHaveBeenCalledWith(
          expect.stringContaining('Copied `packages/package-a/file2.js`'),
        )
        expect(logger.log).not.toHaveBeenCalledWith(
          expect.stringContaining('Copied `packages/package-a/file1.js`'),
        )
        expect(logger.error).toHaveBeenCalledWith('One or more file copies failed:', expect.any(Error))
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('should exit with code 1 instead of hanging when a copy fails during --scan-once', async () => {
      vi.useFakeTimers()

      try {
        vi.mocked(getPackageJson).mockReset().mockReturnValue(undefined)
        vi.mocked(fs.existsSync).mockReset().mockReturnValue(true)
        copyFileMock.mockRejectedValue(new Error('EACCES'))

        await watcher(mockSource, mockDestination, undefined, { ...mockOptions, scanOnce: true })

        const chokidarCallbacks: Record<string, Function> = {}
        mockChokidarInstance.on.mock.calls.forEach(([event, callback]) => {
          chokidarCallbacks[event] = callback
        })

        await chokidarCallbacks.all('change', '/source/packages/package-a/file1.js')
        await chokidarCallbacks.ready()
        await vi.runAllTimersAsync()

        expect(process.exit).toHaveBeenCalledWith(1)
        expect(process.exit).not.toHaveBeenCalledWith(0)
        expect(setJsonResult).not.toHaveBeenCalled()
      }
      finally {
        copyFileMock.mockImplementation(async () => {})
        vi.useRealTimers()
      }
    })
  })

  describe('watch-mode JSON events', () => {
    function captureCallbacks() {
      const callbacks: Record<string, Function> = {}
      mockChokidarInstance.on.mock.calls.forEach(([event, callback]) => {
        callbacks[event] = callback
      })
      return callbacks
    }

    beforeEach(() => {
      vi.mocked(getPackageJson).mockReset().mockReturnValue(undefined)
      vi.mocked(fs.existsSync).mockReset().mockReturnValue(true)
      copyFileMock.mockImplementation(async () => {})
    })

    it('should sum up the initial copies in a ready event and report later copies one by one', async () => {
      await watcher(mockSource, mockDestination, undefined, mockOptions)
      const callbacks = captureCallbacks()

      await callbacks.all('add', '/source/packages/package-a/index.js')
      await callbacks.all('add', '/source/packages/package-a/dist/a.js')
      await callbacks.ready()
      await new Promise(resolve => setImmediate(resolve))

      expect(vi.mocked(emitJsonEvent).mock.calls.map(([event]) => event)).toEqual([
        {
          event: 'ready',
          mode: 'copy',
          packages: ['package-a'],
          copiedFiles: 2,
        },
      ])

      await callbacks.all('change', '/source/packages/package-a/dist/a.js')
      await new Promise(resolve => setImmediate(resolve))

      expect(emitJsonEvent).toHaveBeenLastCalledWith({ event: 'copied', package: 'package-a', file: 'dist/a.js' })
    })

    it('should report a failed copy after the initial scan as an error event and keep watching', async () => {
      vi.useFakeTimers()

      try {
        await watcher(mockSource, mockDestination, undefined, mockOptions)
        const callbacks = captureCallbacks()
        await callbacks.ready()
        await vi.runAllTimersAsync()

        copyFileMock.mockRejectedValue(new Error('EACCES'))
        await callbacks.all('change', '/source/packages/package-a/index.js')
        // Exhausts the retries. Without a handler the rejection would be unhandled and fail this test
        await vi.runAllTimersAsync()

        expect(emitJsonEvent).toHaveBeenLastCalledWith({
          event: 'error',
          error: { message: 'Failed to copy `packages/package-a/index.js`: EACCES' },
        })
        expect(process.exit).not.toHaveBeenCalled()

        // Still watching: the next change is copied
        copyFileMock.mockImplementation(async () => {})
        await callbacks.all('change', '/source/packages/package-a/index.js')
        await vi.runAllTimersAsync()

        expect(emitJsonEvent).toHaveBeenLastCalledWith({ event: 'copied', package: 'package-a', file: 'index.js' })
      }
      finally {
        copyFileMock.mockImplementation(async () => {})
        vi.useRealTimers()
      }
    })

    it('should only get ready once every initial copy is done, even when one of them failed', async () => {
      vi.useFakeTimers()

      try {
        // index.js keeps failing, slow.js finishes late, and late.js changes while the others are still copying
        let finishSlow = () => {}
        copyFileMock.mockImplementation(async (src: string) => {
          if (src.endsWith('index.js'))
            throw new Error('EACCES')
          if (src.endsWith('slow.js'))
            await new Promise<void>((resolve) => { finishSlow = resolve })
        })

        await watcher(mockSource, mockDestination, undefined, mockOptions)
        const callbacks = captureCallbacks()
        await callbacks.all('add', '/source/packages/package-a/index.js')
        await callbacks.all('add', '/source/packages/package-a/slow.js')
        await callbacks.ready()
        await callbacks.all('add', '/source/packages/package-a/late.js')
        // index.js exhausts its retries
        await vi.runAllTimersAsync()

        expect(emitJsonEvent).not.toHaveBeenCalled()

        finishSlow()
        await vi.runAllTimersAsync()

        expect(vi.mocked(emitJsonEvent).mock.calls.map(([event]) => event)).toEqual([
          {
            event: 'error',
            error: { message: '1 file copy failed: EACCES' },
          },
          {
            event: 'ready',
            mode: 'copy',
            packages: ['package-a'],
            copiedFiles: 2,
          },
        ])
        expect(process.exit).not.toHaveBeenCalled()
      }
      finally {
        copyFileMock.mockImplementation(async () => {})
        vi.useRealTimers()
      }
    })

    it('should report a failed --force-verdaccio publish and still get ready', async () => {
      vi.mocked(publishPackagesAndInstall).mockRejectedValueOnce(new Error('E401'))

      await watcher(mockSource, mockDestination, undefined, { ...mockOptions, forceVerdaccio: true })
      const callbacks = captureCallbacks()
      await callbacks.ready()
      await new Promise(resolve => setImmediate(resolve))

      expect(vi.mocked(emitJsonEvent).mock.calls.map(([event]) => event)).toEqual([
        {
          event: 'error',
          error: {
            message: 'E401',
            hint: expect.stringContaining('restart secco'),
          },
        },
        {
          event: 'ready',
          mode: 'copy',
          packages: ['package-a'],
          copiedFiles: 0,
        },
      ])
    })

    it.each([
      [false, 'keep watching and copy files'],
      [true, 'exit with code 1'],
    ])('should, when publishing after the initial scan fails and scanOnce is %s, %s', async (scanOnce) => {
      vi.mocked(checkDepsChanges).mockResolvedValueOnce({ didDepsChange: true, pkgNotInstalled: false })
      vi.mocked(publishPackagesAndInstall).mockRejectedValueOnce(new Error('Failed to publish'))
      vi.mocked(getDependantPackages).mockReturnValueOnce(new Set(['package-a']))

      await watcher(mockSource, mockDestination, undefined, { ...mockOptions, scanOnce })
      const callbacks = captureCallbacks()
      await callbacks.all('change', '/source/packages/package-a/package.json')
      await callbacks.all('add', '/source/packages/package-a/index.js')
      await callbacks.ready()
      await new Promise(resolve => setImmediate(resolve))

      expect(publishPackagesAndInstall).toHaveBeenCalled()
      if (scanOnce) {
        expect(process.exit).toHaveBeenCalledWith(1)
        expect(setJsonResult).not.toHaveBeenCalled()
        return
      }
      expect(process.exit).not.toHaveBeenCalled()
      expect(vi.mocked(emitJsonEvent).mock.calls.map(([event]) => event)).toEqual([
        {
          event: 'error',
          error: {
            message: 'Failed to publish',
            hint: expect.stringContaining('restart secco'),
          },
        },
        {
          event: 'ready',
          mode: 'copy',
          packages: ['package-a'],
          copiedFiles: 2,
        },
      ])
    })

    it('should report verdaccio as the mode after a --force-verdaccio publish', async () => {
      await watcher(mockSource, mockDestination, undefined, { ...mockOptions, forceVerdaccio: true })
      const callbacks = captureCallbacks()
      await callbacks.ready()
      await new Promise(resolve => setImmediate(resolve))

      expect(emitJsonEvent).toHaveBeenCalledWith(expect.objectContaining({ event: 'ready', mode: 'verdaccio' }))
    })
  })

  describe('packages parameter filtering', () => {
    it('should only watch specified packages when packages parameter is provided', async () => {
      // Specify only package-a
      const packages = ['package-a']

      await watcher(mockSource, mockDestination, packages, mockOptions)

      // Should only watch package-a directory
      expect(chokidar.watch).toHaveBeenCalledWith(
        ['/source/packages/package-a'],
        expect.any(Object),
      )
    })

    it('should watch intersection of specified packages and seen packages', async () => {
      // Mock traversePkgDeps to return both packages as seen
      vi.mocked(traversePkgDeps).mockReturnValue({
        seenPackages: ['package-a', 'package-b', 'package-c'],
        depTree: {},
      })

      // Specify only package-a and package-c
      const packages = ['package-a', 'package-c']

      await watcher(mockSource, mockDestination, packages, mockOptions)

      // Should watch intersection (package-a only, since package-c is not in source)
      expect(chokidar.watch).toHaveBeenCalledWith(
        expect.arrayContaining(['/source/packages/package-a']),
        expect.any(Object),
      )
    })
  })
})
