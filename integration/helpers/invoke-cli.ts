import type { ExecaSyncError } from 'execa'
import type { Buffer } from 'node:buffer'
import process from 'node:process'
import { execa, execaSync } from 'execa'
import { join } from 'pathe'
import strip from 'strip-ansi'
import { createLogsMatcher } from './matcher'

const CLI_TIMEOUT_MS = 10_000
const builtCliLocation = join(__dirname, '..', '..', 'dist', 'cli.mjs')
const fixturesLocation = join(__dirname, '..', 'fixtures')

type CreateLogsMatcherReturn = ReturnType<typeof createLogsMatcher>
export type InvokeResult = [exitCode: number | undefined, logsMatcher: CreateLogsMatcherReturn]
export interface InvokeStreamsResult {
  exitCode: number | undefined
  stdout: string
  stderr: string
}

export function SeccoCLI() {
  let env: Record<string, string | undefined> = {}
  let cwd = ''
  let cliLocation = builtCliLocation
  let input = ''

  const self = {
    setEnv: (_env: Record<string, string | undefined>) => {
      env = _env
      return self
    },
    setCwd: (_cwd: string) => {
      cwd = _cwd
      return self
    },
    setFixture: (_fixture: string) => {
      cwd = join(fixturesLocation, _fixture)
      return self
    },
    setCliLocation: (_cliLocation: string) => {
      cliLocation = _cliLocation
      return self
    },
    setInput: (_input: string) => {
      input = _input
      return self
    },
    invoke: (args: Array<string>): InvokeResult => {
      try {
        const results = execaSync(
          process.execPath,
          [cliLocation].concat(args),
          {
            cwd,
            env: buildEnv(env),
            extendEnv: false,
            input,
            timeout: CLI_TIMEOUT_MS,
          },
        )

        return [
          results.exitCode,
          createLogsMatcher(strip(results.stderr.toString() + results.stdout.toString())),
        ]
      }
      catch (e) {
        const execaError = e as ExecaSyncError

        return [
          execaError.exitCode,
          createLogsMatcher(strip((execaError.stderr?.toString() || ``) + (execaError.stdout?.toString() || ``))),
        ]
      }
    },

    /**
     * Like invoke(), but keeps stdout and stderr apart (e.g. for --json)
     */
    invokeStreams: (args: Array<string>): InvokeStreamsResult => {
      const results = execaSync(process.execPath, [cliLocation].concat(args), {
        cwd,
        env: buildEnv(env),
        extendEnv: false,
        input,
        timeout: CLI_TIMEOUT_MS,
        reject: false,
        // Keep the final newline so tests can check the exact framing of the JSON line
        stripFinalNewline: false,
      })

      return {
        exitCode: results.exitCode,
        // Raw, so ANSI codes or extra lines on stdout make the JSON assertions fail
        stdout: results.stdout.toString(),
        stderr: strip(results.stderr.toString()),
      }
    },

    /**
     * Start a long-running process (e.g. watch mode) without blocking. Caller is responsible for killing it.
     */
    spawn: (args: Array<string>) => {
      const subprocess = execa(process.execPath, [cliLocation].concat(args), {
        cwd,
        env: buildEnv(env),
        extendEnv: false,
        all: true,
        reject: false,
        timeout: CLI_TIMEOUT_MS * 3,
      })
      let output = ''
      subprocess.all.on('data', (chunk: Buffer) => {
        output += strip(chunk.toString())
      })
      let stdout = ''
      subprocess.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString()
      })

      return {
        getOutput: () => output,
        getStdout: () => stdout,
        stop: async () => {
          subprocess.kill()
          await subprocess
        },
      }
    },
  }

  return self
}

function buildEnv(env: Record<string, string | undefined>) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    CI: process.env.CI,
    SECCO_VERDACCIO_PORT: process.env.SECCO_VERDACCIO_PORT,
    NODE_ENV: 'production',
    ...env,
  }
}
