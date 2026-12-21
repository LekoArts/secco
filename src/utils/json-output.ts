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

export interface JsonErrorResult {
  ok: false
  error: {
    message: string
    hint?: string
  }
}

export type JsonResult = JsonSuccessResult | JsonErrorResult

export interface JsonErrorDetails {
  message: string
  hint?: string
}

/**
 * Watch mode prints one of these per line (NDJSON) instead of a single result
 */
export type JsonWatchEvent
  = | ({ event: 'ready' } & Omit<JsonSuccessResult, 'ok'>)
    | { event: 'copied', package: string, file: string }
    | ({ event: 'warning' } & JsonErrorDetails)
    | { event: 'error', error: JsonErrorDetails }
    | ({ event: 'exit' } & JsonResult)
    | { event: 'exit', ok: true, signal: string }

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

/**
 * A synchronous write so the line isn't lost when process.exit() follows right after a log.
 * writeSync can write fewer bytes than asked (e.g. to a full pipe), so keep going until everything is out
 */
function writeLine(value: JsonResult | JsonWatchEvent) {
  const line = Buffer.from(`${JSON.stringify(value)}\n`)
  let written = 0
  while (written < line.length)
    written += writeSync(1, line, written)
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
 * Move all logs to stderr and print exactly one JSON result line to stdout when the process exits
 */
export function enableJsonOutput() {
  if (isEnabled)
    return
  isEnabled = true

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

  // Stopping watch mode with Ctrl+C or SIGTERM is the normal way out, and Node doesn't emit 'exit' for it
  onExit((_code, signal) => {
    if (!signal || !isWatch || hasExited)
      return
    hasExited = true
    writeLine({ event: 'exit', ok: true, signal })
  })
}

/**
 * Switch from a single result to one event per line, for watch mode
 */
export function enableJsonWatchEvents() {
  isWatch = true
}

export function emitJsonEvent(event: JsonWatchEvent) {
  if (isEnabled && isWatch && !hasExited)
    writeLine(event)
}

export function setJsonResult(result: JsonSuccessResult) {
  successResult = result
}
