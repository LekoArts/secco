import type { ConsolaReporter, LogObject } from 'consola'
import { Buffer } from 'node:buffer'
import { writeSync } from 'node:fs'
import process from 'node:process'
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

let isEnabled = false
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
 * Remembers the latest error/fatal log so the JSON error can repeat it without touching every call site
 */
const errorCaptureReporter: ConsolaReporter = {
  log(logObj) {
    if (logObj.type === 'error' || logObj.type === 'fatal')
      lastErrorMessage = argsToText(logObj.args)
  },
}

/**
 * Turn the collected state into the single result object. The first paragraph of an error log becomes the message, the rest the hint.
 */
export function buildJsonResult(exitCode: number, success: JsonSuccessResult | undefined, errorText: string | undefined): JsonResult {
  if (success && exitCode === 0)
    return success

  const [message, ...rest] = (errorText || `secco exited with code ${exitCode}`).split(/\n\s*\n/)
  const hint = rest.join('\n\n').trim()

  return {
    ok: false,
    error: hint
      ? {
          message: message.trim(),
          hint,
        }
      : {
          message: message.trim(),
        },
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
    // A synchronous write so the line isn't lost when process.exit() follows right after a log.
    // writeSync can write fewer bytes than asked (e.g. to a full pipe), so keep going until everything is out
    const line = Buffer.from(`${JSON.stringify(buildJsonResult(code, successResult, lastErrorMessage))}\n`)
    let written = 0
    while (written < line.length)
      written += writeSync(1, line, written)
  })
}

export function setJsonResult(result: JsonSuccessResult) {
  successResult = result
}
