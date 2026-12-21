import type { JsonErrorResult } from '../../../src/utils/json-output'
import { join } from 'node:path'
import { createTempDir, fileExists } from '../../helpers/files'
import { SeccoCLI } from '../../helpers/invoke-cli'

describe('unknown options', () => {
  it('should fail instead of silently ignoring an unknown flag', () => {
    const [exitCode, logs] = SeccoCLI().setFixture('empty').invoke(['--bogus'])

    logs.should.contain('Unknown option: --bogus')
    logs.should.contain('secco --help')
    logs.should.not.contain('.seccorc')
    expect(exitCode).toBe(1)
  })

  it('should suggest the closest flag for a typo instead of starting watch mode', () => {
    const [exitCode, logs] = SeccoCLI().setFixture('empty').invoke(['--scan-onc'])

    logs.should.contain('Unknown option: --scan-onc')
    logs.should.contain('Did you mean --scan-once?')
    expect(exitCode).toBe(1)
  })

  it('should reject unknown flags on the init command', () => {
    const [exitCode, logs] = SeccoCLI().setFixture('empty').invoke(['init', '--sorce=/tmp', '--yes'])

    logs.should.contain('Did you mean --source?')
    expect(exitCode).toBe(1)
  })

  it.each([
    [
      ['--scan-once', '--json', '--bogus'],
      'Unknown option: --bogus',
    ],
    [
      ['-s', '--json', '--bogus'],
      'Unknown option: --bogus',
    ],
    [
      ['frobnicate', '--scan-once', '--json'],
      'Unknown command: frobnicate',
    ],
  ])('should print the parsing error of %j as a single JSON result', (args, message) => {
    const { exitCode, stdout } = SeccoCLI().setFixture('empty').invokeStreams(args)

    const result = JSON.parse(stdout) as JsonErrorResult & { event?: string }
    expect(result.event).toBeUndefined()
    expect(result.ok).toBe(false)
    expect(result.error.message).toContain(message)
    expect(exitCode).toBe(1)
  })

  it.each([
    [
      ['--scan-onc', '--json'],
      'Unknown option: --scan-onc',
    ],
    [
      ['--scan-onc', '--json=true'],
      'Unknown option: --scan-onc',
    ],
    [
      ['frobnicate', '--json'],
      'Unknown command: frobnicate',
    ],
  ])('should print the parsing error of %j as watch mode\'s exit event', (args, message) => {
    const { exitCode, stdout } = SeccoCLI().setFixture('empty').invokeStreams(args)

    const result = JSON.parse(stdout) as JsonErrorResult & { event?: string }
    expect(result.event).toBe('exit')
    expect(result.ok).toBe(false)
    expect(result.error.message).toContain(message)
    expect(exitCode).toBe(1)
  })

  it.each([
    [
      ['--scan-onc', '--no-json'],
    ],
    [
      ['--scan-onc', '--', '--json'],
    ],
  ])('should keep the plain error for %j', (args) => {
    const { exitCode, stdout, stderr } = SeccoCLI().setFixture('empty').invokeStreams(args)

    expect(stdout + stderr).toContain('Unknown option: --scan-onc')
    expect(stdout).not.toContain('"ok"')
    expect(exitCode).toBe(1)
  })

  it('should reject --json on the init command', async () => {
    // A temp dir, so a regression that writes .seccorc can't leak into the shared fixtures
    const [testDir, cleanup] = await createTempDir('init-json')

    try {
      const [exitCode, logs] = SeccoCLI().setCwd(testDir).invoke([
        'init',
        '--source=/tmp',
        '--yes',
        '--json',
      ])

      logs.should.contain('The --json flag isn\'t supported by `secco init`.')
      expect(exitCode).toBe(1)
      expect(await fileExists(join(testDir, '.seccorc'))).toBe(false)
    }
    finally {
      await cleanup()
    }
  })

  it.each([
    [
      ['--scan-once', '--verbose'],
    ],
    [
      ['-s'],
    ],
    [
      ['-f'],
    ],
    [
      ['-s', '-f'],
    ],
    [
      ['packages', 'a', 'b'],
    ],
    [
      [''],
    ],
  ])('should still accept %j', (args) => {
    const [exitCode, logs] = SeccoCLI().setFixture('empty').invoke(args)

    // Parsing succeeds, so secco proceeds to config handling and reports the missing .seccorc
    logs.should.not.contain('Unknown option')
    logs.should.contain('No `.seccorc` file found in')
    expect(exitCode).toBe(1)
  })
})
