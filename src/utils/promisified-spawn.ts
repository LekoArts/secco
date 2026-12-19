import type { Options } from 'execa'
import process from 'node:process'
import { execa } from 'execa'
import { CLI_NAME } from '../constants'
import { logger } from './logger'

type SpawnStdio = 'inherit' | 'ignore' | ['inherit', 2, 'inherit']

const defaultSpawnArgs: { cwd: string, stdio: SpawnStdio } = {
  cwd: process.cwd(),
  stdio: 'inherit',
}

/**
 * `inherit-to-stderr` shows child output like `inherit`, but writes the child's stdout to stderr
 */
export function setDefaultSpawnStdio(stdio: 'inherit' | 'ignore' | 'inherit-to-stderr') {
  defaultSpawnArgs.stdio = stdio === 'inherit-to-stderr'
    ? ['inherit', 2, 'inherit']
    : stdio
}

export type PromisifiedSpawnArgs = [string, Array<string>, Options?]

export async function promisifiedSpawn([cmd, args = [], spawnArgs = {}]: PromisifiedSpawnArgs) {
  const spawnOptions = {
    ...defaultSpawnArgs,
    ...spawnArgs,
  }

  try {
    return await execa(cmd, args, spawnOptions)
  }
  catch (e) {
    if (spawnOptions.stdio === 'ignore') {
      logger.log(
        `\nCommand "${cmd} ${args.join(
          ' ',
        )}" failed.\nTo see details of failed command, rerun \`${CLI_NAME}\` with \`--verbose\` flag.\n`,
      )
    }
    throw e
  }
}
