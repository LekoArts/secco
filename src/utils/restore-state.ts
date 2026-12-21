import type { PackageJson } from '../types'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { homedir } from 'node:os'
import process from 'node:process'
import { dirname, join } from 'pathe'
import { CLI_NAME } from '../constants'

/**
 * The state lives in the user's cache directory, keyed by the destination path.
 * Inside the destination it would either show up in `git status` or, in `node_modules`, get wiped by Yarn Berry's install.
 */
export function getRestoreStatePath(cwd: string) {
  const cacheDir = process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
  const key = createHash('sha256').update(cwd).digest('hex').slice(0, 16)
  return join(cacheDir, CLI_NAME, 'restore', `${key}.json`)
}

// Files a package manager may create or change while installing from the local registry. `.yarnrc.yml` holds the registry settings secco sets for Yarn Berry.
export const RESTORE_FILES = [
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  '.yarnrc.yml',
]

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const

export interface RestoreState {
  /** The destination, used to drop states of destinations that no longer exist */
  cwd: string
  packages: Array<string>
  /** Absolute path of a package.json → its contents before secco's first install */
  manifests: Record<string, string>
  /** Absolute path → base64 contents before secco's first install (`bun.lockb` is binary), `null` if the file didn't exist */
  files: Record<string, string | null>
}

function readOrNull(path: string) {
  return fs.existsSync(path)
    ? fs.readFileSync(path, 'utf8')
    : null
}

export function readRestoreState(cwd: string): RestoreState | null {
  const content = readOrNull(getRestoreStatePath(cwd))
  return content === null
    ? null
    : JSON.parse(content) as RestoreState
}

/**
 * Remember what the destination looked like before secco installs from the local registry, so `secco restore` can undo it.
 * Entries that are already recorded are kept: after a second run the files contain secco's temporary versions, not the originals.
 */
export function recordRestoreState({ cwd, manifestPaths, packages }: { cwd: string, manifestPaths: Array<string>, packages: Array<string> }) {
  pruneRestoreStates()
  const state: RestoreState = readRestoreState(cwd) ?? {
    cwd,
    packages: [],
    manifests: {},
    files: {},
  }

  state.packages = [
    ...new Set([
      ...state.packages,
      ...packages,
    ]),
  ]

  for (const manifestPath of manifestPaths) {
    const content = readOrNull(manifestPath)
    if (!(manifestPath in state.manifests) && content !== null)
      state.manifests[manifestPath] = content
  }

  for (const file of RESTORE_FILES) {
    const path = join(cwd, file)
    if (!(path in state.files)) {
      state.files[path] = fs.existsSync(path)
        ? fs.readFileSync(path).toString('base64')
        : null
    }
  }

  const statePath = getRestoreStatePath(cwd)
  fs.mkdirSync(dirname(statePath), { recursive: true })
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2))
}

/**
 * Delete the states of destinations that were deleted (e.g. temporary directories), so they don't pile up in the cache
 */
function pruneRestoreStates() {
  const stateDir = dirname(getRestoreStatePath(''))
  if (!fs.existsSync(stateDir))
    return

  for (const file of fs.readdirSync(stateDir)) {
    const path = join(stateDir, file)
    try {
      const { cwd } = JSON.parse(fs.readFileSync(path, 'utf8')) as RestoreState
      if (!fs.existsSync(cwd))
        fs.rmSync(path)
    }
    catch {
      fs.rmSync(path, { force: true })
    }
  }
}

function isSeccoVersion(spec: unknown) {
  return typeof spec === 'string' && spec.includes(`-${CLI_NAME}-`)
}

/**
 * Put back the original dependency entries of packages that point at a temporary secco version.
 * Everything else in the current manifest, including the user's own edits, stays as it is.
 */
export function restoreManifestDeps({ current, original, packages }: { current: PackageJson, original: PackageJson, packages: Array<string> }) {
  const manifest = structuredClone(current)
  let changed = false

  for (const name of packages) {
    const usesSeccoVersion = DEPENDENCY_FIELDS.some(field => isSeccoVersion(manifest[field]?.[name]))
    if (!usesSeccoVersion)
      continue

    for (const field of DEPENDENCY_FIELDS) {
      const originalSpec = original[field]?.[name]
      if (originalSpec !== undefined) {
        manifest[field] = { ...manifest[field], [name]: originalSpec }
      }
      else if (manifest[field] && name in manifest[field]) {
        const { [name]: _removed, ...rest } = manifest[field]
        if (Object.keys(rest).length === 0 && !(field in original))
          delete manifest[field]
        else
          manifest[field] = rest
      }
    }
    changed = true
  }

  return { changed, manifest }
}
