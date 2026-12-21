import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { getRestoreFiles, getRestoreStatePath, isSeccoVersion, readRestoreState, recordRestoreState, restoreManifestDeps } from '../restore-state'

const SECCO = '1.0.0-secco-1797858787051-klt8'

describe('isSeccoVersion', () => {
  it.each([SECCO, '0.0.2-beta.1-secco-1797858787051-a1b2'])('matches %s', (spec) => {
    expect(isSeccoVersion(spec)).toBe(true)
  })

  it.each([
    '^1.0.0',
    'file:../my-secco-fork',
    'github:me/lib-secco-1-x',
    'workspace:*',
    undefined,
  ])('does not match %s', (spec) => {
    expect(isSeccoVersion(spec)).toBe(false)
  })
})

describe('restoreManifestDeps', () => {
  it('puts back the original range and keeps other edits', () => {
    const { changed, manifest } = restoreManifestDeps({
      current: {
        name: 'app',
        private: true,
        dependencies: { 'pkg-a': SECCO, 'other': '^2.0.0' },
      },
      original: {
        fields: ['dependencies'],
        packages: {
          'pkg-a': { dependencies: '^1.0.0' },
        },
      },
    })

    expect(changed).toBe(true)
    expect(manifest).toEqual({
      name: 'app',
      private: true,
      dependencies: { 'pkg-a': '^1.0.0', 'other': '^2.0.0' },
    })
  })

  it('removes a package that secco added and a field that only secco created', () => {
    const { manifest } = restoreManifestDeps({
      current: {
        dependencies: { 'pkg-a': SECCO },
        devDependencies: { vitest: '^5.0.0' },
      },
      original: {
        fields: ['devDependencies'],
        packages: { 'pkg-a': {} },
      },
    })

    expect(manifest).toEqual({
      devDependencies: { vitest: '^5.0.0' },
    })
  })

  it('keeps an empty field that existed before', () => {
    const { manifest } = restoreManifestDeps({
      current: {
        dependencies: { 'pkg-a': SECCO },
      },
      original: {
        fields: ['dependencies'],
        packages: { 'pkg-a': {} },
      },
    })

    expect(manifest).toEqual({ dependencies: {} })
  })

  it('moves a package back to its original field', () => {
    const { manifest } = restoreManifestDeps({
      current: {
        dependencies: { 'pkg-a': SECCO },
      },
      original: {
        fields: ['dependencies', 'devDependencies'],
        packages: {
          'pkg-a': { devDependencies: '^1.0.0' },
        },
      },
    })

    expect(manifest).toEqual({
      dependencies: {},
      devDependencies: { 'pkg-a': '^1.0.0' },
    })
  })

  it('only touches the fields that point at a secco version', () => {
    const { manifest } = restoreManifestDeps({
      current: {
        dependencies: { 'pkg-a': SECCO },
        peerDependencies: { 'pkg-a': '^3.0.0' },
      },
      original: {
        fields: ['dependencies', 'peerDependencies'],
        packages: {
          'pkg-a': { dependencies: '^1.0.0', peerDependencies: '^1.0.0' },
        },
      },
    })

    // The user changed the peer range after the run
    expect(manifest).toEqual({
      dependencies: { 'pkg-a': '^1.0.0' },
      peerDependencies: { 'pkg-a': '^3.0.0' },
    })
  })

  it('leaves a package alone once the user moved it off the secco version', () => {
    const current = {
      dependencies: { 'pkg-a': 'file:../my-secco-fork' },
    }
    const { changed, manifest } = restoreManifestDeps({
      current,
      original: {
        fields: ['dependencies'],
        packages: {
          'pkg-a': { dependencies: '^1.0.0' },
        },
      },
    })

    expect(changed).toBe(false)
    expect(manifest).toEqual(current)
  })

  it('does not bring back an entry the user removed', () => {
    const { manifest } = restoreManifestDeps({
      current: {
        dependencies: { 'pkg-a': SECCO },
      },
      original: {
        fields: ['dependencies', 'peerDependencies'],
        packages: {
          'pkg-a': { dependencies: '^1.0.0', peerDependencies: '^1.0.0' },
        },
      },
    })

    expect(manifest).toEqual({
      dependencies: { 'pkg-a': '^1.0.0' },
    })
  })

  it('does not mutate its input', () => {
    const current = {
      dependencies: { 'pkg-a': SECCO },
    }
    restoreManifestDeps({
      current,
      original: {
        fields: ['dependencies'],
        packages: {
          'pkg-a': { dependencies: '^1.0.0' },
        },
      },
    })

    expect(current).toEqual({
      dependencies: { 'pkg-a': SECCO },
    })
  })
})

describe('getRestoreFiles', () => {
  it('only covers the files of the package manager in use', () => {
    expect(getRestoreFiles({ name: 'npm', command: 'npm' })).toEqual(['package-lock.json', 'npm-shrinkwrap.json'])
    expect(getRestoreFiles({ name: 'pnpm', command: 'pnpm' })).toEqual(['pnpm-lock.yaml'])
    expect(getRestoreFiles({ name: 'yarn', command: 'yarn', majorVersion: '1' })).toEqual(['yarn.lock'])
    expect(getRestoreFiles({ name: 'yarn', command: 'yarn', majorVersion: '4' })).toEqual(['yarn.lock', '.yarnrc.yml'])
    expect(getRestoreFiles({ name: 'bun', command: 'bun' })).toEqual(['bun.lock', 'bun.lockb'])
  })
})

describe('recordRestoreState', () => {
  let cwd: string
  let cacheDir: string
  let manifestPath: string

  const base64 = (text: string) => Buffer.from(text).toString('base64')
  const writeManifest = (manifest: Record<string, unknown>) => fs.writeFileSync(manifestPath, JSON.stringify(manifest))

  beforeEach(() => {
    cwd = fs.mkdtempSync(join(tmpdir(), 'secco-restore-'))
    cacheDir = fs.mkdtempSync(join(tmpdir(), 'secco-cache-'))
    manifestPath = join(cwd, 'package.json')
    vi.stubEnv('XDG_CACHE_HOME', cacheDir)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    fs.rmSync(cwd, { recursive: true, force: true })
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  it('returns null without a recorded state', () => {
    expect(readRestoreState(cwd)).toBeNull()
  })

  it('records package entries, existing fields and files that do not exist yet', () => {
    writeManifest({
      dependencies: { 'pkg-a': '^1.0.0' },
    })
    fs.writeFileSync(join(cwd, 'yarn.lock'), 'lock v1')

    recordRestoreState({
      cwd,
      manifestPaths: [manifestPath],
      packages: ['pkg-a', 'pkg-b'],
      files: ['yarn.lock', '.yarnrc.yml'],
    })

    const state = readRestoreState(cwd)!
    expect(state.manifests[manifestPath]).toEqual({
      fields: ['dependencies'],
      packages: {
        'pkg-a': { dependencies: '^1.0.0' },
        'pkg-b': {},
      },
    })
    expect(state.files).toEqual({
      [join(cwd, 'yarn.lock')]: {
        data: base64('lock v1'),
        mode: fs.statSync(join(cwd, 'yarn.lock')).mode & 0o777,
      },
      [join(cwd, '.yarnrc.yml')]: null,
    })
  })

  it('only records listed packages per workspace when unlisted ones are not touched', () => {
    const workspaceB = join(cwd, 'b.json')
    writeManifest({
      dependencies: { 'pkg-a': '^1.0.0' },
    })
    fs.writeFileSync(workspaceB, JSON.stringify({
      dependencies: { 'pkg-b': '^1.0.0' },
    }))
    recordRestoreState({
      cwd,
      manifestPaths: [manifestPath, workspaceB],
      packages: ['pkg-a', 'pkg-b'],
      onlyListedIn: ['dependencies', 'devDependencies', 'peerDependencies'],
      files: [],
    })

    // The user later adds pkg-a to workspace B, and a second run rewrites it
    fs.writeFileSync(workspaceB, JSON.stringify({
      dependencies: { 'pkg-b': '^1.0.0', 'pkg-a': '^1.2.0' },
    }))
    recordRestoreState({
      cwd,
      manifestPaths: [manifestPath, workspaceB],
      packages: ['pkg-a', 'pkg-b'],
      onlyListedIn: ['dependencies', 'devDependencies', 'peerDependencies'],
      files: [],
    })

    const state = readRestoreState(cwd)!
    expect(state.manifests[manifestPath]!.packages).toEqual({
      'pkg-a': { dependencies: '^1.0.0' },
    })
    expect(state.manifests[workspaceB]!.packages).toEqual({
      'pkg-b': { dependencies: '^1.0.0' },
      'pkg-a': { dependencies: '^1.2.0' },
    })

    const { manifest } = restoreManifestDeps({
      current: {
        dependencies: { 'pkg-b': SECCO, 'pkg-a': SECCO },
      },
      original: state.manifests[workspaceB]!,
    })
    expect(manifest).toEqual({
      dependencies: { 'pkg-b': '^1.0.0', 'pkg-a': '^1.2.0' },
    })
  })

  it('does not record a package a workspace only lists in a field secco does not rewrite', () => {
    writeManifest({
      optionalDependencies: { 'pkg-a': '^1.0.0' },
    })
    recordRestoreState({
      cwd,
      manifestPaths: [manifestPath],
      packages: ['pkg-a'],
      onlyListedIn: ['dependencies', 'devDependencies', 'peerDependencies'],
      files: [],
    })

    expect(readRestoreState(cwd)!.manifests[manifestPath]!.packages).toEqual({})
  })

  it('stores the state privately in the cache directory', () => {
    writeManifest({})
    recordRestoreState({
      cwd,
      manifestPaths: [manifestPath],
      packages: ['pkg-a'],
      files: [],
    })

    const statePath = getRestoreStatePath(cwd)
    expect(statePath.startsWith(cacheDir)).toBe(true)
    expect(fs.statSync(statePath).mode & 0o777).toBe(0o600)
  })

  it('keeps the first recording of a package but records packages a later run adds', () => {
    writeManifest({
      dependencies: { 'pkg-a': '^1.0.0' },
    })
    fs.writeFileSync(join(cwd, 'yarn.lock'), 'original lock')
    recordRestoreState({
      cwd,
      manifestPaths: [manifestPath],
      packages: ['pkg-a'],
      files: ['yarn.lock'],
    })

    // After the first run pkg-a points at secco, and the user added pkg-b themselves
    writeManifest({
      dependencies: { 'pkg-a': SECCO, 'pkg-b': '^2.0.0' },
    })
    fs.writeFileSync(join(cwd, 'yarn.lock'), 'lock with secco versions')
    recordRestoreState({
      cwd,
      manifestPaths: [manifestPath],
      packages: ['pkg-a', 'pkg-b'],
      files: ['yarn.lock'],
    })

    const state = readRestoreState(cwd)!
    expect(state.manifests[manifestPath]!.packages).toEqual({
      'pkg-a': { dependencies: '^1.0.0' },
      'pkg-b': { dependencies: '^2.0.0' },
    })
    expect(state.files[join(cwd, 'yarn.lock')]?.data).toBe(base64('original lock'))

    // Restoring after the second run puts back both user-chosen ranges
    const { manifest } = restoreManifestDeps({
      current: {
        dependencies: { 'pkg-a': SECCO, 'pkg-b': '2.0.0-secco-1797858787052-zz99' },
      },
      original: state.manifests[manifestPath]!,
    })
    expect(manifest).toEqual({
      dependencies: { 'pkg-a': '^1.0.0', 'pkg-b': '^2.0.0' },
    })
  })

  it('keeps the state of a destination whose parent is missing (e.g. unmounted drive)', () => {
    const unmounted = join(cwd, 'volume', 'app')
    recordRestoreState({
      cwd: unmounted,
      manifestPaths: [],
      packages: ['pkg-a'],
      files: [],
    })
    recordRestoreState({
      cwd,
      manifestPaths: [],
      packages: ['pkg-a'],
      files: [],
    })

    expect(fs.existsSync(getRestoreStatePath(unmounted))).toBe(true)
  })

  it('drops the states of destinations that no longer exist and keeps unreadable ones', () => {
    const gone = fs.mkdtempSync(join(tmpdir(), 'secco-gone-'))
    recordRestoreState({
      cwd: gone,
      manifestPaths: [],
      packages: ['pkg-a'],
      files: [],
    })
    fs.rmSync(gone, { recursive: true })

    const unreadable = join(cacheDir, 'secco', 'restore', 'broken.json')
    fs.writeFileSync(unreadable, '{ not json')

    recordRestoreState({
      cwd,
      manifestPaths: [],
      packages: ['pkg-a'],
      files: [],
    })

    expect(fs.existsSync(getRestoreStatePath(gone))).toBe(false)
    expect(fs.existsSync(getRestoreStatePath(cwd))).toBe(true)
    expect(fs.existsSync(unreadable)).toBe(true)
  })
})

describe('getRestoreStatePath', () => {
  it('gives each destination its own state file', () => {
    expect(getRestoreStatePath('/projects/app-a')).not.toBe(getRestoreStatePath('/projects/app-b'))
  })
})
