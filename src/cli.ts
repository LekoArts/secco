#!/usr/bin/env node

import type { ArgumentsCamelCase } from 'yargs'
import type { CliArguments } from './types'
import process from 'node:process'
import yargs from 'yargs'
import { hideBin, Parser } from 'yargs/helpers'
import { initialize } from './commands/init'
import { restore } from './commands/restore'
import { CLI_NAME, CONFIG_FILE_NAME } from './constants'
import { main } from './main'
import { enableJsonOutput } from './utils/json-output'
import { logger } from './utils/logger'
import { getUnknownArguments, suggestOption } from './utils/suggest-option'

// Long options of all commands, used to suggest a fix for mistyped flags
const KNOWN_OPTIONS = [
  'scan-once',
  'force-verdaccio',
  'json',
  'verbose',
  'help',
  'version',
  'source',
  'yes',
]

const input = hideBin(process.argv)
const yargsInstace = yargs(input)

yargsInstace
  .scriptName(CLI_NAME)
  .usage('Usage: $0 <command>')
  .command(
    '$0',
    'Scan destination and copy files from source',
    () => {},
    async (argv: ArgumentsCamelCase<CliArguments>) => {
      // The default command takes no positionals, so anything here is a mistyped command
      // Empty strings come from scripts like `secco "$FLAGS"` and stay allowed
      const unknown = argv._.filter(arg => arg !== '')
      if (unknown.length > 0) {
        if (argv.json)
          enableJsonOutput(argv.scanOnce ? 'result' : 'events')
        logger.fatal(`Unknown command: ${unknown.join(' ')}

See the available commands:
  ${CLI_NAME} --help`)
        process.exit(1)
      }
      await main(argv)
    },
  )
  .command(
    'packages [packageNames...]',
    'Specify list of packages you want to link',
    y => y.positional('packageNames', {
      describe: 'Names of packages to link',
      type: 'string',
      array: true,
    }),
    async (argv: ArgumentsCamelCase<CliArguments>) => {
      await main(argv)
    },
  )
  .command(
    'init',
    `Initialize a new ${CONFIG_FILE_NAME} file`,
    y => y.options({
      source: {
        type: 'string',
        description: 'Absolute path to the source directory',
      },
      yes: {
        type: 'boolean',
        description: 'Skip confirmation prompts (required in non-interactive mode)',
      },
    }),
    (argv) => {
      if (argv.json) {
        logger.fatal(`The --json flag isn't supported by \`${CLI_NAME} init\`.`)
        process.exit(1)
      }
      return initialize(argv)
    },
  )
  .command(
    'restore',
    'Undo the changes from installing through the local registry',
    () => {},
    (argv: ArgumentsCamelCase<CliArguments>) => {
      if (argv.json) {
        logger.fatal(`The --json flag isn't supported by \`${CLI_NAME} restore\`.`)
        process.exit(1)
      }
      // Restore always covers the whole destination, so don't let `secco restore some-package` look like it does less
      const unexpected = argv._.slice(1).filter(arg => arg !== '')
      if (unexpected.length > 0) {
        logger.fatal(`\`${CLI_NAME} restore\` doesn't take arguments: ${unexpected.join(' ')}`)
        process.exit(1)
      }
      return restore(argv)
    },
  )
  .option('scan-once', {
    alias: 's',
    type: 'boolean',
    default: false,
    description: 'Scan source once and do not start file watching',
  })
  .option('force-verdaccio', {
    alias: 'f',
    type: 'boolean',
    default: false,
    description: 'Always install through the local Verdaccio registry at startup (watch mode still copies later changes)',
  })
  .option('json', {
    type: 'boolean',
    default: false,
    description: 'Print JSON to stdout and logs to stderr: one result with --scan-once, otherwise one event per line',
  })
  // Standard verbose option
  .option('verbose', {
    type: 'boolean',
    default: false,
    description: 'Output verbose logging',
  })
  // Some examples on how to use secco
  .example([
    ['$0', 'Scan destination and copy files from source'],
    ['$0 --scan-once', 'Copy once and exit, e.g. in CI or scripts'],
    ['$0 --scan-once --json', 'Copy once and print a machine-readable result, e.g. for coding agents'],
    ['$0 --json', 'Watch and print one JSON event per line (ready, copied, warning, error, exit)'],
    ['$0 packages ars aurea', 'Copy specified packages from source to destination'],
    ['$0 restore', 'Go back to the published packages after secco installed from its local registry'],
    ['$0 init --source=/absolute/path --yes', 'Create a .seccorc file in the current dir with the provided source path without any prompts'],
  ])
  .epilogue(`Environment variables:
  SECCO_SOURCE_PATH     Absolute path to the source, used instead of ${CONFIG_FILE_NAME}
  SECCO_VERDACCIO_PORT  Port of the local Verdaccio registry (default: 4873)
  VERBOSE               Same as --verbose

Learn more: https://secco.lekoarts.de`)
  .alias('help', 'h')
  .alias('version', 'v')
  .wrap(yargsInstace.terminalWidth())
  // Ignoring a mistyped flag like --scan-onc would silently start the never-ending watch mode
  .strictOptions()
  .recommendCommands()
  .fail((msg, err) => {
    // Parsing stopped before main() could switch on JSON output, so the error still reaches --json callers as JSON.
    // yargs' parser handles --json=true, --no-json, and anything after --
    const parsed = Parser(input, {
      boolean: ['json', 'scan-once'],
      alias: {
        'scan-once': ['s'],
      },
    })
    const isJson = parsed.json === true
    // Without --scan-once the caller expects watch mode's events, so the error arrives as its exit event
    if (isJson) {
      enableJsonOutput(parsed['scan-once'] === true || parsed._[0] === 'init'
        ? 'result'
        : 'events')
    }

    // Errors thrown by command handlers keep yargs' default output
    if (err) {
      if (isJson)
        logger.fatal(err.message)
      else
        console.error(msg)
      process.exit(1)
    }
    const unknownArguments = getUnknownArguments(msg)
    const suggestions = unknownArguments
      .map(arg => suggestOption(arg, KNOWN_OPTIONS))
      .filter(Boolean)
    const message = unknownArguments.length > 0
      ? `Unknown ${unknownArguments.length > 1
        ? 'options'
        : 'option'}: ${unknownArguments.map(arg => `${arg.length > 1
        ? '--'
        : '-'}${arg}`).join(', ')}`
      : msg
    logger.fatal(`${message}${suggestions.length > 0
      ? `\nDid you mean ${suggestions.join(', ')}?`
      : ''}

See the available options:
  ${CLI_NAME} --help`)
    process.exit(1)
  })
  .showHelpOnFail(false)
  .detectLocale(false)
  .parseAsync()
