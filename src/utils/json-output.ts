import type { ConsolaReporter, LogObject } from 'consola'
import { Buffer } from 'node:buffer'
import { writeSync } from 'node:fs'
import process from 'node:process'
import { onExit } from 'signal-exit'
import { logger } from './logger'

export interface JsonSuccessResult {
  ok: true
  mode: 'copy' | 'verdaccio'
  packages: Array<string>
  copiedFiles: number
}

export interface JsonErrorDetails {
  message: string
  hint?: string
}

export interface JsonErrorResult {
  ok: false
  error: JsonErrorDetails
}

export type JsonResult = JsonSuccessResult | JsonErrorResult

/**
 * `result`: one JSON result when the process exits (--scan-once). `events`: one event per line (watch mode)
 */
export type JsonOutputMode = 'result' | 'events'

// Ctrl+C and SIGTERM are how watch mode is meant to be stopped, any other signal means something went wrong
const EXPECTED_SIGNALS = new Set(['SIGINT', 'SIGTERM'])

/**
 * Watch mode prints one of these per line (NDJSON) instead of a single result
 */
export type JsonWatchEvent
  = | ({ event: 'ready' } & Omit<JsonSuccessResult, 'ok'>)
    | { event: 'copied', package: string, file: string }
    | ({ event: 'warning' } & JsonErrorDetails)
    | { event: 'error', error: JsonErrorDetails }
    | ({ event: 'exit' } & JsonResult)
    | ({ event: 'exit', signal: string } & ({ ok: true } | JsonErrorResult))

let isEnabled = false
let isWatch = false
let hasExited = false
let successResult: JsonSuccessResult | undefined
let lastErrorMessage: string | undefined

function argsToText(args: LogObject['args']): string {
  return args
    .map(arg => (arg instanceof Error
      ? arg.message
      : String(arg)))
    .join(' ')
    .trim()
}

/**
 * The first paragraph of a log becomes the message, the rest the hint
 */
function toErrorDetails(text: string): JsonErrorDetails {
  const [message, ...rest] = text.split(/\n\s*\n/)
  const hint = rest.join('\n\n').trim()

  return hint
    ? {
        message: message.trim(),
        hint,
      }
    : {
        message: message.trim(),
      }
}

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4))

/**
 * A synchronous write so the line isn't lost when process.exit() follows right after a log.
 * writeSync can write fewer bytes than asked, or none (EAGAIN) when a slow reader lets the pipe fill up.
 * Like a blocking pipe, wait for the reader then, but sleep in between instead of spinning on the CPU
 */
function writeLine(value: JsonResult | JsonWatchEvent) {
  const line = Buffer.from(`${JSON.stringify(value)}\n`)
  let written = 0
  while (written < line.length) {
    try {
      written += writeSync(1, line, written)
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN')
        throw error
      Atomics.wait(sleepBuffer, 0, 0, 10)
    }
  }
}

/**
 * Remembers the latest error/fatal log so the JSON error can repeat it without touching every call site.
 * In watch mode warnings (e.g. dependencies changed) are passed on as events.
 */
const errorCaptureReporter: ConsolaReporter = {
  log(logObj) {
    if (logObj.type === 'error' || logObj.type === 'fatal') {
      lastErrorMessage = argsToText(logObj.args)
    }
    else if (logObj.type === 'warn' && isWatch && !hasExited) {
      writeLine({
        event: 'warning',
        ...toErrorDetails(argsToText(logObj.args)),
      })
    }
  },
}

/**
 * Turn the collected state into the single result object. The first paragraph of an error log becomes the message, the rest the hint.
 */
export function buildJsonResult(exitCode: number, success: JsonSuccessResult | undefined, errorText: string | undefined): JsonResult {
  if (success && exitCode === 0)
    return success

  return {
    ok: false,
    error: toErrorDetails(errorText || `secco exited with code ${exitCode}`),
  }
}

export function isJsonOutput() {
  return isEnabled
}

/**
 * Move all logs to stderr and print JSON to stdout: one result line when the process exits, or in `events` mode one event per line ending with an `exit` event
 */
export function enableJsonOutput(mode: JsonOutputMode) {
  if (isEnabled)
    return
  isEnabled = true
  isWatch = mode === 'events'

  logger.options.stdout = process.stderr
  logger.addReporter(errorCaptureReporter)

  process.once('exit', (code) => {
    if (hasExited)
      return
    hasExited = true
    const result = buildJsonResult(code, successResult, lastErrorMessage)
    writeLine(isWatch
      ? { event: 'exit', ...result }
      : result)
  })

  // Node doesn't emit 'exit' when a signal stops the process, which is the normal way to stop watch mode
  onExit((_code, signal) => {
    if (!signal || !isWatch || hasExited)
      return
    hasExited = true
    writeLine(EXPECTED_SIGNALS.has(signal)
      ? { event: 'exit', signal, ok: true }
      : {
          event: 'exit',
          signal,
          ok: false,
          error: { message: `secco was stopped by ${signal}` },
        })
  })
}

export function emitJsonEvent(event: JsonWatchEvent) {
  if (isEnabled && isWatch && !hasExited)
    writeLine(event)
}

export function setJsonResult(result: JsonSuccessResult) {
  successResult = result
}
