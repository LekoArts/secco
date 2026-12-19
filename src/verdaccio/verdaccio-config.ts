import type { Config as VerdaccioConfig } from '@verdaccio/types'
import os from 'node:os'
import { join } from 'pathe'
import { CLI_NAME } from '../constants'

// One storage per port: two secco processes can only share a registry if they share a port, so they never reset each other's storage
const PORT = Number.parseInt(process.env.SECCO_VERDACCIO_PORT || '') || 4873 // Default
const STORAGE = join(os.tmpdir(), 'verdaccio', `storage-${PORT}`)

// @ts-expect-error: Verdaccio's types are wrong
export const VERDACCIO_CONFIG: VerdaccioConfig = {
  storage: STORAGE,
  port: PORT,
  max_body_size: '100mb',
  web: {
    enable: true,
    title: CLI_NAME,
  },
  self_path: './',
  log: {
    type: 'stdout',
    format: 'pretty-timestamped',
    level: 'warn',
  },
  auth: {
    htpasswd: {
      file: join(STORAGE, 'htpasswd'),
      // The default (bcrypt) blocks the server for ~250ms on every authenticated request, which serializes all publishes. The password is a random throwaway for a localhost-only registry, so a fast hash is fine.
      algorithm: 'sha1',
    },
  },
  packages: {
    '**': {
      access: ['$all'],
      publish: ['$all'],
      proxy: ['npmjs'],
    },
  },
  uplinks: {
    npmjs: {
      url: 'https://registry.npmjs.org/',
      // default is 2 max_fails - on flaky networks that cause a lot of failed installations
      max_fails: 10,
    },
  },
}

export const REGISTRY_URL = `http://localhost:${VERDACCIO_CONFIG.port}`
