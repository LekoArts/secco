import { Buffer } from 'node:buffer'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildJsonResult } from '../json-output'

const { writeSyncMock, onExitMock } = vi.hoisted(() => ({
  writeSyncMock: vi.fn(),
  onExitMock: vi.fn(),
}))
vi.mock('signal-exit', () => ({ onExit: onExitMock }))
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  writeSync: writeSyncMock,
}))

describe('buildJsonResult', () => {
  const success = {
    ok: true as const,
    mode: 'copy' as const,
    packages: ['a'],
    copiedFiles: 2,
  }

  it('should return the success result on exit code 0', () => {
    expect(buildJsonResult(0, success, undefined)).toEqual(success)
  })

  it('should split the last error log into message and hint', () => {
    expect(buildJsonResult(1, undefined, 'No `.seccorc` file found in /x\n\nPlease run `secco init`.\nOr use env vars.')).toEqual({
      ok: false,
      error: { message: 'No `.seccorc` file found in /x', hint: 'Please run `secco init`.\nOr use env vars.' },
    })
  })

  it('should omit the hint for single paragraph errors', () => {
    expect(buildJsonResult(1, undefined, 'Installation failed')).toEqual({
      ok: false,
      error: { message: 'Installation failed' },
    })
  })

  it('should report a failure even if a success result was set', () => {
    expect(buildJsonResult(1, success, 'Boom')).toEqual({
      ok: false,
      error: { message: 'Boom' },
    })
  })

  it('should fall back to the exit code without any error log', () => {
    expect(buildJsonResult(2, undefined, undefined)).toEqual({
      ok: false,
      error: { message: 'secco exited with code 2' },
    })
  })
})

describe('enableJsonOutput', () => {
  let written = ''

  beforeEach(() => {
    written = ''
    // Accepts everything it's given, like a pipe with room to spare
    writeSyncMock.mockImplementation((_fd: number, buffer: Buffer, offset = 0) => {
      written += buffer.subarray(offset).toString()
      return buffer.length - offset
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    writeSyncMock.mockReset()
    onExitMock.mockReset()
    vi.resetModules()
  })

  it('should route all logs to stderr and print the result once on exit', async () => {
    const onceSpy = vi.spyOn(process, 'once').mockImplementation(() => process)
    const { logger } = await import('../logger')
    const { enableJsonOutput, isJsonOutput, setJsonResult } = await import('../json-output')

    expect(isJsonOutput()).toBe(false)
    expect(logger.options.stdout).toBe(process.stdout)

    enableJsonOutput('result')
    enableJsonOutput('result')

    expect(isJsonOutput()).toBe(true)
    expect(logger.options.stdout).toBe(process.stderr)
    expect(onceSpy).toHaveBeenCalledTimes(1)

    setJsonResult({
      ok: true,
      mode: 'copy',
      packages: ['a'],
      copiedFiles: 1,
    })
    const onExit = onceSpy.mock.calls[0][1] as (code: number) => void
    onExit(0)

    expect(writeSyncMock).toHaveBeenCalledWith(1, expect.any(Buffer), 0)
    expect(written).toBe('{"ok":true,"mode":"copy","packages":["a"],"copiedFiles":1}\n')
  })

  it('should use the last error log for the JSON error', async () => {
    const onceSpy = vi.spyOn(process, 'once').mockImplementation(() => process)
    const { logger } = await import('../logger')
    const { enableJsonOutput } = await import('../json-output')
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)

    enableJsonOutput('result')
    logger.error('First error')
    logger.fatal('Failed to publish', new Error('E401'))
    const onExit = onceSpy.mock.calls[0][1] as (code: number) => void
    onExit(1)

    expect(written).toBe('{"ok":false,"error":{"message":"Failed to publish E401"}}\n')
  })

  it('should keep writing until the whole line is out when writeSync writes only part of it', async () => {
    const onceSpy = vi.spyOn(process, 'once').mockImplementation(() => process)
    const { enableJsonOutput } = await import('../json-output')
    // A full pipe: only 5 bytes per call
    writeSyncMock.mockImplementation((_fd: number, buffer: Buffer, offset = 0) => {
      const chunk = buffer.subarray(offset, offset + 5)
      written += chunk.toString()
      return chunk.length
    })

    enableJsonOutput('result')
    const onExit = onceSpy.mock.calls[0][1] as (code: number) => void
    onExit(3)

    expect(written).toBe('{"ok":false,"error":{"message":"secco exited with code 3"}}\n')
    expect(writeSyncMock.mock.calls.length).toBeGreaterThan(1)
  })

  it('should wait and retry instead of throwing when the pipe is full (EAGAIN)', async () => {
    const onceSpy = vi.spyOn(process, 'once').mockImplementation(() => process)
    const waitSpy = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
    const { enableJsonOutput } = await import('../json-output')
    let calls = 0
    writeSyncMock.mockImplementation((_fd: number, buffer: Buffer, offset = 0) => {
      calls += 1
      if (calls <= 2)
        throw Object.assign(new Error('EAGAIN'), { code: 'EAGAIN' })
      written += buffer.subarray(offset).toString()
      return buffer.length - offset
    })

    enableJsonOutput('result')
    const onExit = onceSpy.mock.calls[0][1] as (code: number) => void
    onExit(3)

    expect(written).toBe('{"ok":false,"error":{"message":"secco exited with code 3"}}\n')
    expect(waitSpy).toHaveBeenCalledTimes(2)
  })

  describe('watch events', () => {
    async function setup(mode: 'result' | 'events' = 'events') {
      const onceSpy = vi.spyOn(process, 'once').mockImplementation(() => process)
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
      const { logger } = await import('../logger')
      const mod = await import('../json-output')
      mod.enableJsonOutput(mode)
      const processExit = onceSpy.mock.calls[0][1] as (code: number) => void
      const signalExit = onExitMock.mock.calls[0][0] as (code: number | null, signal: string | null) => void
      const lines = () => written.trim().split('\n').map(line => JSON.parse(line) as unknown)
      return {
        logger,
        ...mod,
        processExit,
        signalExit,
        lines,
      }
    }

    it('should not print events outside watch mode', async () => {
      const { emitJsonEvent, logger, signalExit } = await setup('result')

      emitJsonEvent({ event: 'copied', package: 'a', file: 'index.js' })
      logger.warn('Dependencies changed')
      signalExit(null, 'SIGINT')

      expect(written).toBe('')
    })

    it('should print one event per line, warnings included', async () => {
      const { emitJsonEvent, logger, lines } = await setup()

      emitJsonEvent({
        event: 'ready',
        mode: 'copy',
        packages: ['a'],
        copiedFiles: 3,
      })
      emitJsonEvent({ event: 'copied', package: 'a', file: 'dist/index.js' })
      logger.warn('Dependencies of `a` changed\n\nRestart secco to install them.')

      expect(lines()).toEqual([
        {
          event: 'ready',
          mode: 'copy',
          packages: ['a'],
          copiedFiles: 3,
        },
        { event: 'copied', package: 'a', file: 'dist/index.js' },
        { event: 'warning', message: 'Dependencies of `a` changed', hint: 'Restart secco to install them.' },
      ])
    })

    it('should end with an exit event when stopped by a signal', async () => {
      const { emitJsonEvent, lines, processExit, signalExit } = await setup()

      signalExit(null, 'SIGTERM')
      // Nothing after the exit event, even if the process emits 'exit' too
      processExit(0)
      emitJsonEvent({ event: 'copied', package: 'a', file: 'index.js' })

      expect(lines()).toEqual([
        { event: 'exit', ok: true, signal: 'SIGTERM' },
      ])
    })

    it('should wrap errors in an exit event', async () => {
      const { logger, lines, processExit, signalExit } = await setup()

      logger.fatal('No `.seccorc` file found')
      processExit(1)
      signalExit(1, null)

      expect(lines()).toEqual([
        {
          event: 'exit',
          ok: false,
          error: { message: 'No `.seccorc` file found' },
        },
      ])
    })

    it('should report other signals as a failed exit', async () => {
      const { lines, signalExit } = await setup()

      signalExit(null, 'SIGHUP')

      expect(lines()).toEqual([
        {
          event: 'exit',
          signal: 'SIGHUP',
          ok: false,
          error: { message: 'secco was stopped by SIGHUP' },
        },
      ])
    })
  })
})
