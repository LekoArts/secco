import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { getRestoreStatePath, readRestoreState, recordRestoreState, restoreManifestDeps } from '../restore-state'

describe('restoreManifestDeps', () => {
  it('puts back the original range of a package on a secco version', () => {
    const { changed, manifest } = restoreManifestDeps({
      current: {
        dependencies: { 'pkg-a': '1.0.0-secco-123-abc', 'other': '^2.0.0' },
      },
      original: {
        dependencies: { 'pkg-a': '^1.0.0', 'other': '^1.0.0' },
      },
      packages: ['pkg-a'],
    })

    expect(changed).toBe(true)
    // `other` was changed by the user afterwards and stays
    expect(manifest).toEqual({
      dependencies: { 'pkg-a': '^1.0.0', 'other': '^2.0.0' },
    })
  })

  it('keeps edits outside of dependencies', () => {
    const { manifest } = restoreManifestDeps({
      current: {
        name: 'app',
        private: true,
        dependencies: { 'pkg-a': '1.0.0-secco-123-abc' },
      },
      original: {
        name: 'app',
        dependencies: { 'pkg-a': '^1.0.0' },
      },
      packages: ['pkg-a'],
    })

    expect(manifest).toEqual({
      name: 'app',
      private: true,
      dependencies: { 'pkg-a': '^1.0.0' },
    })
  })

  it('removes a package that secco added', () => {
    const { changed, manifest } = restoreManifestDeps({
      current: {
        dependencies: { 'pkg-a': '1.0.0-secco-123-abc' },
        devDependencies: { 'vitest': '^5.0.0', 'pkg-b': '2.0.0-secco-123-abc' },
      },
      original: {
        devDependencies: { vitest: '^5.0.0' },
      },
      packages: ['pkg-a', 'pkg-b'],
    })

    expect(changed).toBe(true)
    expect(manifest).toEqual({
      devDependencies: { vitest: '^5.0.0' },
    })
  })

  it('moves a package back to its original field', () => {
    const { manifest } = restoreManifestDeps({
      current: {
        dependencies: { 'pkg-a': '1.0.0-secco-123-abc' },
      },
      original: {
        dependencies: {},
        devDependencies: { 'pkg-a': '^1.0.0' },
      },
      packages: ['pkg-a'],
    })

    expect(manifest).toEqual({
      dependencies: {},
      devDependencies: { 'pkg-a': '^1.0.0' },
    })
  })

  it('leaves a package alone once the user moved it off the secco version', () => {
    const current = {
      dependencies: { 'pkg-a': '^3.0.0' },
    }
    const { changed, manifest } = restoreManifestDeps({
      current,
      original: {
        dependencies: { 'pkg-a': '^1.0.0' },
      },
      packages: ['pkg-a'],
    })

    expect(changed).toBe(false)
    expect(manifest).toEqual(current)
  })

  it('does not mutate its input', () => {
    const current = {
      dependencies: { 'pkg-a': '1.0.0-secco-123-abc' },
    }
    restoreManifestDeps({
      current,
      original: {
        dependencies: { 'pkg-a': '^1.0.0' },
      },
      packages: ['pkg-a'],
    })

    expect(current).toEqual({
      dependencies: { 'pkg-a': '1.0.0-secco-123-abc' },
    })
  })
})

describe('recordRestoreState', () => {
  let cwd: string
  let cacheDir: string

  beforeEach(() => {
    cwd = fs.mkdtempSync(join(tmpdir(), 'secco-restore-'))
    cacheDir = fs.mkdtempSync(join(tmpdir(), 'secco-cache-'))
    vi.stubEnv('XDG_CACHE_HOME', cacheDir)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    fs.rmSync(cwd, { recursive: true, force: true })
    fs.rmSync(cacheDir, { recursive: true, force: true })
  })

  const base64 = (text: string) => Buffer.from(text).toString('base64')

  it('returns null without a recorded state', () => {
    expect(readRestoreState(cwd)).toBeNull()
  })

  it('records manifests, lockfiles and files that do not exist yet', () => {
    const manifestPath = join(cwd, 'package.json')
    fs.writeFileSync(manifestPath, '{"dependencies":{"pkg-a":"^1.0.0"}}')
    fs.writeFileSync(join(cwd, 'package-lock.json'), 'lock v1')

    recordRestoreState({
      cwd,
      manifestPaths: [manifestPath],
      packages: ['pkg-a'],
    })

    const state = readRestoreState(cwd)!
    expect(state.packages).toEqual(['pkg-a'])
    expect(state.manifests).toEqual({ [manifestPath]: '{"dependencies":{"pkg-a":"^1.0.0"}}' })
    expect(state.files[join(cwd, 'package-lock.json')]).toBe(base64('lock v1'))
    expect(state.files[join(cwd, '.yarnrc.yml')]).toBeNull()
    expect(getRestoreStatePath(cwd).startsWith(cacheDir)).toBe(true)
    expect(fs.existsSync(getRestoreStatePath(cwd))).toBe(true)
  })

  it('keeps the first recording on later runs and adds new packages', () => {
    const manifestPath = join(cwd, 'package.json')
    fs.writeFileSync(manifestPath, 'original manifest')
    fs.writeFileSync(join(cwd, 'package-lock.json'), 'original lock')
    recordRestoreState({
      cwd,
      manifestPaths: [manifestPath],
      packages: ['pkg-a'],
    })

    fs.writeFileSync(manifestPath, 'manifest with secco versions')
    fs.writeFileSync(join(cwd, 'package-lock.json'), 'lock with secco versions')
    fs.writeFileSync(join(cwd, '.yarnrc.yml'), 'npmRegistryServer: http://localhost:4873')
    recordRestoreState({
      cwd,
      manifestPaths: [manifestPath],
      packages: ['pkg-a', 'pkg-b'],
    })

    const state = readRestoreState(cwd)!
    expect(state.packages).toEqual(['pkg-a', 'pkg-b'])
    expect(state.manifests[manifestPath]).toBe('original manifest')
    expect(state.files[join(cwd, 'package-lock.json')]).toBe(base64('original lock'))
    expect(state.files[join(cwd, '.yarnrc.yml')]).toBeNull()
  })
})

describe('pruning', () => {
  it('drops the states of destinations that no longer exist', () => {
    const cacheDir = fs.mkdtempSync(join(tmpdir(), 'secco-cache-'))
    vi.stubEnv('XDG_CACHE_HOME', cacheDir)
    const gone = fs.mkdtempSync(join(tmpdir(), 'secco-gone-'))
    const kept = fs.mkdtempSync(join(tmpdir(), 'secco-kept-'))

    try {
      recordRestoreState({
        cwd: gone,
        manifestPaths: [],
        packages: ['pkg-a'],
      })
      fs.rmSync(gone, { recursive: true })
      recordRestoreState({
        cwd: kept,
        manifestPaths: [],
        packages: ['pkg-a'],
      })

      expect(fs.existsSync(getRestoreStatePath(gone))).toBe(false)
      expect(fs.existsSync(getRestoreStatePath(kept))).toBe(true)
    }
    finally {
      vi.unstubAllEnvs()
      fs.rmSync(kept, { recursive: true, force: true })
      fs.rmSync(cacheDir, { recursive: true, force: true })
    }
  })
})

describe('getRestoreStatePath', () => {
  it('gives each destination its own state file', () => {
    expect(getRestoreStatePath('/projects/app-a')).not.toBe(getRestoreStatePath('/projects/app-b'))
  })
})
