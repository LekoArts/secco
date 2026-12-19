import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildJsonResult } from '../json-output'

const { writeSyncMock } = vi.hoisted(() => ({
  writeSyncMock: vi.fn(),
}))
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
  afterEach(() => {
    vi.restoreAllMocks()
    writeSyncMock.mockReset()
    vi.resetModules()
  })

  it('should route all logs to stderr and print the result once on exit', async () => {
    const onceSpy = vi.spyOn(process, 'once').mockImplementation(() => process)
    const { logger } = await import('../logger')
    const { enableJsonOutput, isJsonOutput, setJsonResult } = await import('../json-output')

    expect(isJsonOutput()).toBe(false)
    expect(logger.options.stdout).toBe(process.stdout)

    enableJsonOutput()
    enableJsonOutput()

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

    expect(writeSyncMock).toHaveBeenCalledWith(1, '{"ok":true,"mode":"copy","packages":["a"],"copiedFiles":1}\n')
  })

  it('should use the last error log for the JSON error', async () => {
    const onceSpy = vi.spyOn(process, 'once').mockImplementation(() => process)
    const { logger } = await import('../logger')
    const { enableJsonOutput } = await import('../json-output')
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)

    enableJsonOutput()
    logger.error('First error')
    logger.fatal('Failed to publish', new Error('E401'))
    const onExit = onceSpy.mock.calls[0][1] as (code: number) => void
    onExit(1)

    expect(writeSyncMock).toHaveBeenCalledWith(1, '{"ok":false,"error":{"message":"Failed to publish E401"}}\n')
  })
})
