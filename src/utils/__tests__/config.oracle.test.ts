import type { Observation, Verdict } from '@tanstack/oracles'
import type { Mock } from 'vitest'
import { isAbsolute } from 'node:path'
import process from 'node:process'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import { read, write } from 'rc9'
import { safeParse } from 'valibot'
import { vi } from 'vitest'
import { configOptions, ConfigSchema, getConfig, isEmpty, setConfig, sourcePathSchema } from '../config'
import { logger } from '../logger'

vi.mock('rc9', async () => {
  const mod = await vi.importActual<typeof import('rc9')>('rc9')
  return {
    ...mod,
    read: vi.fn(),
    write: vi.fn(),
  }
})

function observationOf(observations: ReadonlyArray<Observation>, checkpoint: string) {
  for (let index = observations.length - 1; index >= 0; index -= 1) {
    if (observations[index].checkpoint === checkpoint)
      return observations[index].value
  }
  return undefined
}

/* ------------------------------------------------------------------ */
/* sourcePathSchema                                                    */
/* ------------------------------------------------------------------ */

interface PathHistory {
  name: string
  input: unknown
}

interface PathExpected {
  output?: string
  error?: string
}

function pathExpectedOf(history: PathHistory): PathExpected {
  const { input, name } = history
  if (typeof input !== 'string')
    return { error: `\`${name}\` must be a string.` }
  const trimmed = input.trim()
  if (!isAbsolute(trimmed))
    return { error: `\`${name}\` must be an absolute path.` }
  return { output: trimmed }
}

function drivePath(history: PathHistory, observe: (checkpoint: string, value: unknown) => void) {
  const result = safeParse(sourcePathSchema(history.name), history.input)
  if (result.success)
    observe('output', result.output)
  else
    observe('error', result.issues[0]?.message)
}

const lawPath = '`sourcePathSchema` trims strings and requires an absolute path'

oracleProperty<PathHistory, PathExpected>({
  id: 'config.source-path-schema',
  law: {
    statement: 'A string input is trimmed and accepted if it is an absolute path; relative strings are rejected with "`<name>` must be an absolute path." and non-strings with "`<name>` must be a string.".',
    authority: 'src/utils/config.ts:63-73 and the existing `sourcePathSchema` tests',
    limits: 'Paths are validated syntactically with `node:path.isAbsolute`; no filesystem access happens.',
  },
  owns: ['src/utils/config.ts#sourcePathSchema'],
  histories: [
    { name: 'source.path', input: '/path/to/source' },
    { name: 'source.path', input: ' /path/to/source ' },
    { name: 'source.path', input: '   ' },
    { name: 'source.path', input: 'path/to/source' },
    { name: 'source.path', input: ' / ' },
    { name: 'SECCO_SOURCE_PATH', input: '/a' },
    { name: 'SECCO_SOURCE_PATH', input: 123 },
    { name: 'SECCO_SOURCE_PATH', input: {} },
    { name: 'SECCO_SOURCE_PATH', input: undefined },
    { name: 'SECCO_SOURCE_PATH', input: null },
  ],
  label: history => JSON.stringify(history),
  model: pathExpectedOf,
  driver: drivePath,
  check: (history, observations, expected) => {
    const law = lawPath
    return differs('parsed path', law, observationOf(observations, 'output'), expected.output)
      ?? differs('error message', law, observationOf(observations, 'error'), expected.error)
      ?? pass
  },
})

/* ------------------------------------------------------------------ */
/* isEmpty                                                             */
/* ------------------------------------------------------------------ */

interface EmptyHistory {
  input: unknown
}

interface EmptyExpected {
  result: boolean
}

function emptyExpectedOf(history: EmptyHistory): EmptyExpected {
  const { input } = history
  return {
    result: typeof input === 'object' && input !== null && Object.keys(input).length === 0,
  }
}

function driveEmpty(history: EmptyHistory, observe: (checkpoint: string, value: unknown) => void) {
  try {
    observe('result', isEmpty(history.input))
  }
  catch (error) {
    observe('threw', error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error))
  }
}

const lawEmpty = '`isEmpty` is true for objects without own enumerable string keys'

oracleProperty<EmptyHistory, EmptyExpected>({
  id: 'config.is-empty',
  law: {
    statement: '`isEmpty` returns true for any object without own enumerable string keys — including arrays, dates and null-prototype objects — and false for non-objects and objects with at least one key.',
    authority: 'src/utils/config.ts:27-32 and the existing `isEmpty` tests',
    limits: 'Symbol-keyed properties are not considered by `Object.keys`, so a symbol-only object counts as empty.',
  },
  owns: ['src/utils/config.ts#isEmpty'],
  histories: [
    { input: {} },
    {
      input: {
        source: { path: '/a' },
      },
    },
    {
      input: { key: 'value' },
    },
    { input: [] },
    {
      input: ['a'],
    },
    { input: null },
    { input: undefined },
    { input: 'not an object' },
    { input: 1 },
    { input: true },
    {
      input: Object.create(null),
    },
  ],
  label: history => Object.prototype.toString.call(history.input),
  model: emptyExpectedOf,
  driver: driveEmpty,
  check: (history, observations, expected) => {
    const law = lawEmpty
    return differs('isEmpty result', law, observationOf(observations, 'result'), expected.result)
      ?? differs('threw', law, observationOf(observations, 'threw'), undefined)
      ?? pass
  },
})

/* ------------------------------------------------------------------ */
/* ConfigSchema                                                        */
/* ------------------------------------------------------------------ */

interface SchemaHistory {
  input: unknown
}

interface SchemaExpected {
  output?: unknown
  errors?: Array<string>
}

function schemaExpectedOf(history: SchemaHistory): SchemaExpected {
  const input = history.input as any
  const validPath = (value: unknown): value is string => typeof value === 'string' && isAbsolute(value.trim())

  if (typeof input !== 'object' || input === null || Object.keys(input).some(key => key !== 'source')) {
    return {
      errors: ['You must pass an object with a `source` key.'],
    }
  }

  if (!('source' in input)) {
    return {
      errors: ['You must pass an object with a `source` key.'],
    }
  }

  const source = input.source
  if (typeof source !== 'object' || source === null || Object.keys(source).some(key => key !== 'path')) {
    return {
      errors: ['The key `source.path` is required and no other keys are allowed.'],
    }
  }

  if (!('path' in source)) {
    return {
      errors: ['The key `source.path` is required and no other keys are allowed.'],
    }
  }

  if (typeof source.path !== 'string') {
    return {
      errors: ['`source.path` must be a string.'],
    }
  }

  if (!validPath(source.path)) {
    return {
      errors: ['`source.path` must be an absolute path.'],
    }
  }

  return {
    output: {
      source: {
        path: source.path.trim(),
      },
    },
  }
}

function driveSchema(history: SchemaHistory, observe: (checkpoint: string, value: unknown) => void) {
  try {
    const result = safeParse(ConfigSchema, history.input)
    if (result.success) {
      observe('output', result.output)
    }
    else {
      observe('errors', [
        ...new Set(result.issues.map(issue => issue.message)),
      ])
    }
  }
  catch (error) {
    observe('threw', error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error))
  }
}

const lawSchema = '`ConfigSchema` accepts exactly a `source.path` absolute path'

oracleProperty<SchemaHistory, SchemaExpected>({
  id: 'config.schema',
  law: {
    statement: '`ConfigSchema` accepts only an object whose sole key is `source`, whose sole key is `path`, holding an absolute path string (trimmed). A missing/extra key or a non-absolute path is rejected with the documented message.',
    authority: 'src/utils/config.ts:75-85 and the existing `configSchema` tests',
    limits: 'Exact valibot issue lists are compared for the sampled inputs; unlisted shapes are not sampled.',
  },
  owns: [
    'src/utils/config.ts#ConfigSchema',
    'src/utils/config.ts#sourcePathSchema',
  ],
  histories: [
    {
      input: {
        source: { path: '/path/to/source' },
      },
    },
    {
      input: {
        source: { path: ' /path/to/source ' },
      },
    },
    {
      input: {
        source: { path: 'path/to/source' },
      },
    },
    {
      input: {
        source: { path: 1 },
      },
    },
    {
      input: { source: {} },
    },
    {
      input: {
        source: { path: '/a', extra: 1 },
      },
    },
    {
      input: {
        source: { path: '/a' },
        extra: 1,
      },
    },
    {
      input: { source: null },
    },
    {
      input: {
        source: ['/a'],
      },
    },
    { input: '/path/to/source' },
    { input: undefined },
    { input: null },
  ],
  label: history => JSON.stringify(history.input) ?? String(history.input),
  model: schemaExpectedOf,
  driver: driveSchema,
  check: (history, observations, expected) => {
    const law = lawSchema
    return differs('parsed config', law, observationOf(observations, 'output'), expected.output)
      ?? differs('errors', law, observationOf(observations, 'errors'), expected.errors)
      ?? differs('threw', law, observationOf(observations, 'threw'), undefined)
      ?? pass
  },
})

/* ------------------------------------------------------------------ */
/* getConfig                                                           */
/* ------------------------------------------------------------------ */

interface ConfigHistory {
  env?: string
  file: unknown
}

interface ConfigExpected {
  config: unknown
  fatal: 'none' | 'missing' | 'invalid'
  exitCode: number | 'none'
  fatals: number
}

function outcome(config: unknown, fatal: ConfigExpected['fatal'], exitCode: ConfigExpected['exitCode']): ConfigExpected {
  return {
    config: fatal === 'none'
      ? config
      : 'exited',
    fatal,
    exitCode,
    fatals: fatal === 'none'
      ? 0
      : 1,
  }
}

function configFileExpected(file: unknown): ConfigExpected {
  if (typeof file !== 'object' || file === null || Object.keys(file).length === 0)
    return outcome({}, 'missing', 1)

  const input = file as any
  const source = input.source
  const sourceOk = Object.keys(input).length === 1
    && typeof source === 'object'
    && source !== null
    && Object.keys(source).length === 1
    && typeof source.path === 'string'
    && isAbsolute(source.path.trim())

  if (!sourceOk)
    return outcome({}, 'invalid', 1)

  return outcome({
    source: {
      path: source.path.trim(),
    },
  }, 'none', 'none')
}

function configExpectedOf(history: ConfigHistory): ConfigExpected {
  if (history.env !== undefined) {
    const trimmed = history.env.trim()
    if (isAbsolute(trimmed)) {
      return outcome({
        source: { path: trimmed },
      }, 'none', 'none')
    }
  }
  return configFileExpected(history.file)
}

function classifyFatal(message: unknown): 'none' | 'missing' | 'invalid' | 'other' {
  const text = String(message)
  if (text.includes('No `.seccorc` file found in'))
    return 'missing'
  if (text.includes('Errors parsing your `.seccorc` file'))
    return 'invalid'
  return 'other'
}

class ExitSignal {
  constructor(public code: unknown) {}
}

function driveConfig(history: ConfigHistory, observe: (checkpoint: string, value: unknown) => void) {
  const originalEnv = process.env.SECCO_SOURCE_PATH
  const fatalSpy = vi.spyOn(logger, 'fatal').mockImplementation(() => undefined as never)
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code: unknown) => {
    throw new ExitSignal(code)
  }) as never)
  ;(read as unknown as Mock).mockReturnValue(history.file)

  if (history.env === undefined)
    delete process.env.SECCO_SOURCE_PATH
  else
    process.env.SECCO_SOURCE_PATH = history.env

  try {
    let config: unknown = 'exited'
    try {
      config = getConfig()
    }
    catch (error) {
      if (!(error instanceof ExitSignal))
        throw error
    }
    observe('result', {
      config,
      fatal: fatalSpy.mock.calls.length === 0
        ? 'none'
        : classifyFatal(fatalSpy.mock.calls[0][0]),
      exitCode: exitSpy.mock.calls[0]?.[0] ?? 'none',
      fatals: fatalSpy.mock.calls.length,
    })
    observe('fatalMessages', fatalSpy.mock.calls.map(call => String(call[0])))
  }
  catch (error) {
    observe('threw', error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error))
  }
  finally {
    fatalSpy.mockRestore()
    exitSpy.mockRestore()
    if (originalEnv === undefined)
      delete process.env.SECCO_SOURCE_PATH
    else
      process.env.SECCO_SOURCE_PATH = originalEnv
  }
}

const lawEnv = 'a valid `SECCO_SOURCE_PATH` wins over `.seccorc`'

oracleProperty<ConfigHistory, ConfigExpected>({
  id: 'config.env-precedence',
  law: {
    statement: 'When `SECCO_SOURCE_PATH` is set to an absolute path (surrounding whitespace ignored), `getConfig` returns that trimmed path, does not read a `.seccorc` file, and neither logs a fatal error nor exits.',
    authority: 'src/utils/config.ts:95-106 and the existing env-var test',
    limits: 'Only `SECCO_SOURCE_PATH` is stubbed; the rest of `process.env` is left alone.',
  },
  owns: ['src/utils/config.ts#getConfig'],
  histories: [
    { env: '/path/to/source', file: {} },
    {
      env: '/env-path',
      file: {
        source: { path: '/file-path' },
      },
    },
    {
      env: ' /env-path ',
      file: {
        source: { path: 'relative' },
      },
    },
    { env: '/env-path', file: undefined },
  ],
  label: history => JSON.stringify(history),
  model: configExpectedOf,
  driver: driveConfig,
  check: (history, observations, expected) => checkConfig(lawEnv, observations, expected),
})

const lawFallback = 'an absent or invalid env var falls back to `.seccorc`'

oracleProperty<ConfigHistory, ConfigExpected>({
  id: 'config.file-fallback',
  law: {
    statement: 'When `SECCO_SOURCE_PATH` is absent or invalid, `getConfig` returns the trimmed `source.path` from `.seccorc` if it is valid; otherwise it logs the matching fatal error, exits once with code 1, and returns an empty object.',
    authority: 'src/utils/config.ts:108-137 and the existing `.seccorc` tests',
    limits: 'The returned config after a fatal error is the empty object the function returns once `process.exit` is stubbed out.',
  },
  owns: [
    'src/utils/config.ts#getConfig',
    'src/utils/config.ts#ConfigSchema',
  ],
  histories: [
    {
      file: {
        source: { path: '/file-path' },
      },
    },
    {
      file: {
        source: { path: ' /file-path ' },
      },
    },
    {
      env: 'relative-path',
      file: {
        source: { path: '/file-path' },
      },
    },
    {
      env: '   ',
      file: {
        source: { path: '/file-path' },
      },
    },
    { env: 'relative-path', file: {} },
    { file: {} },
    { file: undefined },
    {
      file: {
        source: { path: 'relative-path' },
      },
    },
    {
      file: {
        source: { path: '/a', extra: 1 },
      },
    },
    {
      file: { source: {} },
    },
    {
      env: 'relative-path',
      file: {
        source: { path: 'relative-path' },
      },
    },
  ],
  label: history => JSON.stringify(history),
  model: configExpectedOf,
  driver: driveConfig,
  check: (history, observations, expected) => checkConfig(lawFallback, observations, expected),
})

const lawOptions = '`configOptions` points `rc9` at `.seccorc` in the working directory'

oracleProperty<Record<string, never>, ExpectedOptions>({
  id: 'config.options',
  law: {
    statement: 'The exported `configOptions` passed to `rc9` names `.seccorc`, targets the current working directory at module load, and reads the nested (non-flat) document.',
    authority: 'src/utils/config.ts:18-26 and `read(configOptions)` in `getConfig`',
    limits: '`dir` is compared to `process.cwd()` when the module was loaded, which is the test runner working directory.',
  },
  owns: ['src/utils/config.ts#configOptions'],
  histories: [{}],
  label: () => 'configOptions',
  model: () => ({
    name: '.seccorc',
    dir: process.cwd(),
    flat: false,
  }),
  driver: (_history, observe) => {
    observe('options', {
      name: configOptions.name,
      dir: configOptions.dir,
      flat: configOptions.flat,
    })
  },
  check: (_history, observations, expected) => differs('configOptions', lawOptions, observationOf(observations, 'options'), expected) ?? pass,
})

interface ExpectedOptions {
  name: string
  dir: string
  flat: boolean
}

const lawSetConfig = '`setConfig` writes the given config to the `.seccorc` location'

oracleProperty<{ config: { source: { path: string } } }, Array<unknown>>({
  id: 'config.set-config',
  law: {
    statement: '`setConfig` hands the given config and the shared `configOptions` (`.seccorc` in the working directory, nested) to `rc9`\'s `write`, so a written config is read back from the same file.',
    authority: 'src/utils/config.ts:145-147',
    limits: '`rc9`\'s `write` is mocked; only its arguments are observed.',
  },
  owns: ['src/utils/config.ts#setConfig'],
  histories: [
    {
      config: {
        source: { path: '/path/to/source' },
      },
    },
    {
      config: {
        source: { path: '/another/path' },
      },
    },
  ],
  label: history => JSON.stringify(history.config),
  model: history => [
    [
      history.config,
      {
        name: '.seccorc',
        dir: process.cwd(),
        flat: false,
      },
    ],
  ],
  driver: (history, observe) => {
    const writeMock = write as unknown as Mock
    writeMock.mockClear()
    setConfig(history.config)
    observe('writeCalls', writeMock.mock.calls)
  },
  check: (_history, observations, expected) => differs('write calls', lawSetConfig, observationOf(observations, 'writeCalls'), expected) ?? pass,
})

interface MessageHistory {
  file: unknown
}

const lawFatalDetail = 'the fatal message lists every validation error'

oracleProperty<MessageHistory, Array<string>>({
  id: 'config.fatal-detail',
  law: {
    statement: 'For an invalid `.seccorc`, the fatal message names every offending key and the reason, including extra keys, unknown top-level keys and non-object documents, so the user can fix the file.',
    authority: 'src/utils/config.ts:34-61 — `logErrors` renders the valibot `flatten` result',
    limits: 'Only substrings for the sampled invalid documents are checked, not the exact full message.',
  },
  owns: ['src/utils/config.ts#logErrors'],
  histories: [
    {
      file: {
        source: { path: 'relative' },
      },
    },
    {
      file: {
        source: { path: 1 },
      },
    },
    {
      file: {
        source: { path: '/a', extra: 1 },
      },
    },
    {
      file: { extra: 1 },
    },
    { file: '/a' },
    {
      file: {
        source: { cwd: '/x' },
      },
    },
  ],
  label: history => JSON.stringify(history.file),
  model: (history) => {
    const expected: Array<string> = []
    const file = history.file as any
    if (typeof file !== 'object' || file === null) {
      expected.push('- You must pass an object with a `source` key.')
      return expected
    }
    for (const key of Object.keys(file)) {
      if (key !== 'source')
        expected.push(`- ${key}\n  - You must pass an object with a \`source\` key.`)
    }
    const source = file.source
    if (typeof source !== 'object' || source === null) {
      expected.push('- source\n  - You must pass an object with a `source` key.')
      return expected
    }
    for (const key of Object.keys(source)) {
      if (key !== 'path')
        expected.push(`- source.${key}\n  - The key \`source.path\` is required and no other keys are allowed.`)
    }
    if (!('path' in source)) {
      if (!expected.some(line => line.startsWith('- source.path')))
        expected.push('- source.path\n  - The key `source.path` is required and no other keys are allowed.')
    }
    else if (typeof source.path !== 'string') {
      expected.push('- source.path\n  - `source.path` must be a string.')
    }
    else if (!isAbsolute(source.path.trim())) {
      expected.push('- source.path\n  - `source.path` must be an absolute path.')
    }
    return expected
  },
  driver: (history, observe) => {
    const fatalSpy = vi.spyOn(logger, 'fatal').mockImplementation(() => undefined as never)
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code: unknown) => {
      throw new ExitSignal(code)
    }) as never)
    const originalEnv = process.env.SECCO_SOURCE_PATH
    delete process.env.SECCO_SOURCE_PATH
    ;(read as unknown as Mock).mockReturnValue(history.file)
    try {
      try {
        getConfig()
      }
      catch (error) {
        if (!(error instanceof ExitSignal))
          observe('runtimeError', String(error))
      }
      observe('messages', fatalSpy.mock.calls.map(call => String(call[0])))
    }
    finally {
      fatalSpy.mockRestore()
      exitSpy.mockRestore()
      if (originalEnv !== undefined)
        process.env.SECCO_SOURCE_PATH = originalEnv
    }
  },
  check: (_history, observations, expected) => {
    const messages = observationOf(observations, 'messages') as Array<string> | undefined
    const message = messages?.[0]
    if (typeof message !== 'string')
      return violation('fatal message', 'no fatal message was logged', lawFatalDetail)
    const missing = expected.filter(line => !message.includes(line))
    if (missing.length > 0)
      return violation('fatal message', `missing from the fatal message:\n${missing.join('\n')}`, lawFatalDetail)
    return pass
  },
})

function checkConfig(law: string, observations: ReadonlyArray<Observation>, expected: ConfigExpected): Verdict {
  const result = observationOf(observations, 'result') as ConfigExpected | undefined
  return differs('returned config', law, result?.config, expected.config)
    ?? differs('first fatal error', law, result?.fatal, expected.fatal)
    ?? differs('first exit code', law, result?.exitCode, expected.exitCode)
    ?? differs('fatal log count', law, result?.fatals, expected.fatals)
    ?? differs('threw', law, observationOf(observations, 'threw'), undefined)
    ?? pass
}
