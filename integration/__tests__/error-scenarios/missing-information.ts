import type { JsonErrorResult } from '../../../src/utils/json-output'
import { cp } from 'node:fs/promises'
import { join } from 'pathe'
import { createTempDir } from '../../helpers/files'
import { SeccoCLI } from '../../helpers/invoke-cli'

const missingSourcePackagesFixtureLocation = join(__dirname, '..', '..', 'fixtures', 'missing-source-packages')
let missingSourcePackagesLocation = ''
let cleanupMissingSourcePackages = async () => {}

describe('missing information', () => {
  beforeAll(async () => {
    const [isolatedDir, cleanup] = await createTempDir('missing-source-packages')
    await cp(missingSourcePackagesFixtureLocation, isolatedDir, { recursive: true })
    missingSourcePackagesLocation = isolatedDir
    cleanupMissingSourcePackages = cleanup
  })

  afterAll(async () => {
    await cleanupMissingSourcePackages()
  })

  it('should display error when no .seccorc or env var is found', () => {
    const [exitCode, logs] = SeccoCLI().setFixture('empty').invoke([''])

    logs.should.contain('No `.seccorc` file found in')
    logs.should.contain('Please run `secco init` to create a new `.seccorc` file.')
    expect(exitCode).toBe(1)
  })

  it('should print the error as JSON with --json', () => {
    const { exitCode, stdout, stderr } = SeccoCLI().setFixture('empty').invokeStreams(['--scan-once', '--json'])

    expect(exitCode).toBe(1)
    expect(stdout).toMatch(/^[^\n]+\n$/)
    const result = JSON.parse(stdout) as JsonErrorResult
    expect(result.ok).toBe(false)
    expect(result.error.message).toContain('No `.seccorc` file found in')
    expect(result.error.hint).toContain('Please run `secco init`')
    expect(stderr).toContain('No `.seccorc` file found in')
  })

  it('should print the error as an exit event in watch mode with --json', () => {
    const { exitCode, stdout } = SeccoCLI().setFixture('empty').invokeStreams(['--json'])

    expect(exitCode).toBe(1)
    expect(stdout).toMatch(/^[^\n]+\n$/)
    expect(JSON.parse(stdout)).toMatchObject({
      event: 'exit',
      ok: false,
      error: {
        message: expect.stringContaining('No `.seccorc` file found in'),
      },
    })
  })

  it('should display error when no package.json is found', () => {
    const [exitCode, logs] = SeccoCLI().setFixture('existing-config-file').invoke([''])

    logs.should.contain('No `package.json` found in')
    logs.should.contain('Current directory must contain a `package.json` file.')
    expect(exitCode).toBe(1)
  })

  it('should display error when no source package is found in package.json', () => {
    const [exitCode, logs] = SeccoCLI().setFixture('missing-source-packages').setEnv({ SECCO_SOURCE_PATH: missingSourcePackagesLocation }).invoke([''])

    logs.should.contain(`You haven't got any source dependencies in your current \`package.json\`.`)
    logs.should.contain(`If you only want to use \`secco\` you'll need to add the dependencies to your \`package.json\`.`)
    expect(exitCode).toBe(1)
  })

  it('should display error when source.path is incorrect', () => {
    const [exitCode, logs] = SeccoCLI().setFixture('missing-source-packages').setEnv({ SECCO_SOURCE_PATH: '/Users/secco' }).invoke([''])

    logs.should.contain(`[fatal] Couldn't find package.json in /Users/secco`)
    expect(exitCode).toBe(1)
  })
})
