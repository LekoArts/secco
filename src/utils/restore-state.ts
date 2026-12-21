import type { Buffer } from 'node:buffer'
import type { PackageManager } from 'nypm'
import type { PackageJson } from '../types'
import { createHash, randomUUID } from 'node:crypto'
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
  const key = createHash('sha256').update(cwd).digest('hex')
  return join(cacheDir, CLI_NAME, 'restore', `${key}.json`)
}

export function isYarnBerry(pm: Pick<PackageManager, 'name' | 'majorVersion'>) {
  return pm.name === 'yarn' && (pm.majorVersion === '3' || pm.majorVersion === '4')
}

/**
 * Files the package manager may create or change while installing from the local registry.
 * For Yarn Berry, `.yarnrc.yml` holds the registry settings that secco sets with `yarn config set`.
 */
export function getRestoreFiles(pm: PackageManager) {
  switch (pm.name) {
    case 'npm':
      return ['package-lock.json', 'npm-shrinkwrap.json']
    case 'pnpm':
      return ['pnpm-lock.yaml']
    case 'yarn':
      return isYarnBerry(pm)
        ? ['yarn.lock', '.yarnrc.yml']
        : ['yarn.lock']
    case 'bun':
      return ['bun.lock', 'bun.lockb']
    default:
      return []
  }
}

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const

type DependencyField = typeof DEPENDENCY_FIELDS[number]

/** A package's entry in each dependency field. An empty object means the manifest didn't list the package */
export type OriginalEntries = Partial<Record<DependencyField, string>>

export interface ManifestState {
  /** Dependency fields the manifest had when secco first touched it, so fields that only secco created are removed again */
  fields: Array<DependencyField>
  /** Package name → its entries before secco first installed it into this manifest */
  packages: Record<string, OriginalEntries>
}

export interface RecordedFile {
  data: string
  mode: number
}

export interface RestoreState {
  /** The destination, used to drop states of destinations that no longer exist */
  cwd: string
  /** Absolute path of a package.json → what secco needs to put back */
  manifests: Record<string, ManifestState>
  /** Absolute path → contents (base64, `bun.lockb` is binary) and mode before secco's first install, `null` if the file didn't exist */
  files: Record<string, RecordedFile | null>
}

export function readRestoreState(cwd: string): RestoreState | null {
  const statePath = getRestoreStatePath(cwd)
  return fs.existsSync(statePath)
    ? JSON.parse(fs.readFileSync(statePath, 'utf8')) as RestoreState
    : null
}

interface RecordRestoreStateArgs {
  cwd: string
  manifestPaths: Array<string>
  packages: Array<string>
  /** Only record packages listed in these fields. Without it, also packages the manifest doesn't list yet (`<pm> add` adds them) */
  onlyListedIn?: ReadonlyArray<DependencyField>
  files: Array<string>
}

/**
 * Remember what the destination looked like before secco installs from the local registry, so `secco restore` can undo it.
 * Entries that are already recorded are kept: after an earlier run they contain secco's temporary versions, not the originals.
 * Packages that a later run installs for the first time are recorded then, so dependencies the user changed between runs are kept.
 */
export function recordRestoreState({ cwd, manifestPaths, packages, onlyListedIn, files }: RecordRestoreStateArgs) {
  pruneRestoreStates()
  const state: RestoreState = readRestoreState(cwd) ?? {
    cwd,
    manifests: {},
    files: {},
  }

  for (const manifestPath of manifestPaths) {
    if (!fs.existsSync(manifestPath))
      continue

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as PackageJson
    const manifestState = state.manifests[manifestPath] ??= {
      fields: DEPENDENCY_FIELDS.filter(field => manifest[field] !== undefined),
      packages: {},
    }

    for (const name of packages) {
      if (name in manifestState.packages)
        continue

      const entries: OriginalEntries = {}
      for (const field of DEPENDENCY_FIELDS) {
        const spec = manifest[field]?.[name]
        if (spec !== undefined)
          entries[field] = spec
      }
      if (!onlyListedIn || onlyListedIn.some(field => entries[field] !== undefined))
        manifestState.packages[name] = entries
    }
  }

  for (const file of files) {
    const path = join(cwd, file)
    if (!(path in state.files)) {
      state.files[path] = fs.existsSync(path)
        ? {
            data: fs.readFileSync(path).toString('base64'),
            mode: fs.statSync(path).mode & 0o777,
          }
        : null
    }
  }

  // Lockfiles and .yarnrc.yml can hold registry credentials, so keep the state private. Write atomically so an interrupted run can't leave half a state behind
  const statePath = getRestoreStatePath(cwd)
  fs.mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 })
  writeFileAtomically(statePath, JSON.stringify(state, null, 2), 0o600)
}

/**
 * Write to a new private temp file and rename it into place: readers never see half a file, and the content never has looser permissions than `mode`
 */
export function writeFileAtomically(path: string, data: string | Buffer, mode: number) {
  const tempPath = `${path}.${CLI_NAME}-${randomUUID()}`
  fs.writeFileSync(tempPath, data, { mode: 0o600, flag: 'wx' })
  try {
    fs.chmodSync(tempPath, mode)
    fs.renameSync(tempPath, path)
  }
  catch (error) {
    // Don't leave a second copy of a file with credentials behind
    fs.rmSync(tempPath, { force: true })
    throw error
  }
}

function isMissing(path: string) {
  try {
    fs.statSync(path)
    return false
  }
  catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

/**
 * Delete the states of destinations that were deleted (e.g. temporary directories), so they don't pile up in the cache.
 * A state that can't be read is left alone, it might still be someone's only way back. So is a destination whose parent directory is missing too, it might be on an unmounted drive.
 */
function pruneRestoreStates() {
  const stateDir = dirname(getRestoreStatePath(''))
  if (!fs.existsSync(stateDir))
    return

  for (const file of fs.readdirSync(stateDir)) {
    if (!file.endsWith('.json'))
      continue

    const path = join(stateDir, file)
    try {
      const { cwd } = JSON.parse(fs.readFileSync(path, 'utf8')) as RestoreState
      if (typeof cwd === 'string' && isMissing(cwd) && fs.existsSync(dirname(cwd)))
        fs.rmSync(path)
    }
    catch {}
  }
}

// Temporary versions look like `1.2.3-secco-1700000000000-abc123`
const SECCO_VERSION = new RegExp(`^\\d+\\.\\d+\\.\\d+\\S*-${CLI_NAME}-\\d+-[\\w-]+$`)

export function isSeccoVersion(spec: unknown) {
  return typeof spec === 'string' && SECCO_VERSION.test(spec)
}

/**
 * Put back the original entries of packages that point at a temporary secco version.
 * Entries that don't point at a secco version, including the user's own edits, stay as they are.
 */
export function restoreManifestDeps({ current, original }: { current: PackageJson, original: ManifestState }) {
  const manifest = structuredClone(current)
  let changed = false

  for (const [name, entries] of Object.entries(original.packages)) {
    const seccoFields = DEPENDENCY_FIELDS.filter(field => isSeccoVersion(manifest[field]?.[name]))
    if (seccoFields.length === 0)
      continue

    for (const field of seccoFields) {
      const originalSpec = entries[field]
      if (originalSpec !== undefined) {
        manifest[field] = { ...manifest[field], [name]: originalSpec }
        continue
      }

      const { [name]: _removed, ...rest } = manifest[field]!
      if (Object.keys(rest).length === 0 && !original.fields.includes(field))
        delete manifest[field]
      else
        manifest[field] = rest
    }

    // `npm install <pkg>` can move a package to another field. Only then put back the entries that went missing, otherwise the user removed them
    if (seccoFields.some(field => entries[field] === undefined)) {
      for (const field of DEPENDENCY_FIELDS) {
        const originalSpec = entries[field]
        if (originalSpec !== undefined && manifest[field]?.[name] === undefined)
          manifest[field] = { ...manifest[field], [name]: originalSpec }
      }
    }

    changed = true
  }

  return { changed, manifest }
}
