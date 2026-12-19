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
