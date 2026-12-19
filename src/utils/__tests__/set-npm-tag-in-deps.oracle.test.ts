import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import { adjustDeps, setNpmTagInDeps } from '../set-npm-tag-in-deps'

type Deps = Record<string, string>

interface Manifest {
  name?: string
  private?: boolean
  scripts?: Record<string, string>
  dependencies?: Deps
  devDependencies?: Deps
  peerDependencies?: Deps
}

interface History {
  manifest: Manifest
  packagesToInstall: Array<string>
  versions: Record<string, string>
}

interface Expected {
  updated: Manifest
  changed: boolean
  inputAfter: Manifest
  adjustDepsResult?: boolean
  adjustDepsAfter?: Deps
}

const FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
] as const

function clone<T>(value: T): T {
  if (value === undefined)
    return value
  return JSON.parse(JSON.stringify(value)) as T
}

function adjustField(deps: Deps | undefined, install: Array<string>, versions: Record<string, string>) {
  if (!deps)
    return { deps, changed: false }

  const adjusted: Deps = {}
  let changed = false
  for (const [name, version] of Object.entries(deps)) {
    if (install.includes(name) && Object.hasOwn(versions, name)) {
      adjusted[name] = versions[name]
      changed = true
    }
    else {
      adjusted[name] = version
    }
  }
  return { deps: adjusted, changed }
}

function expectedOf(history: History): Expected {
  const updated: Manifest = clone(history.manifest)
  let changed = false
  for (const field of FIELDS) {
    const result = adjustField(history.manifest[field], history.packagesToInstall, history.versions)
    if (result.deps)
      updated[field] = result.deps
    changed = result.changed || changed
  }

  return {
    updated,
    changed,
    inputAfter: clone(history.manifest),
  }
}

function labelOf(history: History) {
  return JSON.stringify(history)
}

function observationOf(observations: ReadonlyArray<Observation>, checkpoint: string) {
  for (let index = observations.length - 1; index >= 0; index -= 1) {
    if (observations[index].checkpoint === checkpoint)
      return observations[index].value
  }
  return undefined
}

function drive(history: History, observe: (checkpoint: string, value: unknown) => void) {
  const input = clone(history.manifest)

  try {
    const { updatedPkgJson, changed } = setNpmTagInDeps({
      packageJson: input,
      packagesToInstall: history.packagesToInstall,
      newlyPublishedPackageVersions: history.versions,
    })
    observe('result', {
      updated: clone(updatedPkgJson),
      changed,
      inputAfter: clone(input),
    })
  }
  catch (error) {
    observe('threw', error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error))
  }

  const adjustInput = clone(history.manifest.dependencies)
  try {
    observe('adjustResult', adjustDeps({
      deps: adjustInput,
      packagesToInstall: history.packagesToInstall,
      newlyPublishedPackageVersions: history.versions,
    }))
    observe('adjustAfter', clone(adjustInput))
  }
  catch (error) {
    observe('adjustThrew', error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error))
  }
}

const lawRewrite = 'packages to install are pinned to their newly published version in every install-relevant field'

oracleProperty<History, Expected>({
  id: 'set-npm-tag-in-deps.rewrite',
  law: {
    statement: 'In `dependencies`, `devDependencies` and `peerDependencies`, an entry whose name is in `packagesToInstall` and has a newly published version is replaced with that exact version. Entries not in `packagesToInstall`, and entries in fields that do not exist, stay unchanged.',
    authority: 'src/utils/set-npm-tag-in-deps.ts:21-52 and the existing workspace tests',
    limits: 'A name listed in `packagesToInstall` without a newly published version is outside this law.',
  },
  owns: [
    'src/utils/set-npm-tag-in-deps.ts#setNpmTagInDeps',
    'src/utils/set-npm-tag-in-deps.ts#adjustDeps',
  ],
  histories: [
    {
      manifest: {
        name: 'destination',
        dependencies: { 'pkg-a': '^1.0.0', 'react': '^18.0.0' },
        devDependencies: { 'pkg-b': '^1.0.0', 'vitest': '^1.0.0' },
        peerDependencies: { 'pkg-a': '^1.0.0', 'react': '^18.0.0' },
      },
      packagesToInstall: ['pkg-a', 'pkg-b'],
      versions: { 'pkg-a': '1.0.0-secco-1', 'pkg-b': '2.0.0-secco-1' },
    },
    {
      manifest: {
        dependencies: { 'pkg-a': 'workspace:*' },
        peerDependencies: { 'pkg-b': '1.0.0' },
      },
      packagesToInstall: ['pkg-a', 'pkg-b'],
      versions: { 'pkg-a': '1.0.0-secco-1', 'pkg-b': '1.0.0-secco-1' },
    },
    {
      // Only dependencies exist.
      manifest: {
        dependencies: { 'pkg-a': '^1.0.0' },
      },
      packagesToInstall: ['pkg-a'],
      versions: { 'pkg-a': '1.0.0-secco-1' },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawRewrite, observations, expected),
})

const lawChanged = '`changed` reports whether any dependency was adjusted'

oracleProperty<History, Expected>({
  id: 'set-npm-tag-in-deps.changed-flag',
  law: {
    statement: '`changed` is true exactly when at least one entry of `dependencies`, `devDependencies` or `peerDependencies` matched `packagesToInstall`; if no entry matches or no dependency field exists, it is false and the manifest is returned as is.',
    authority: 'src/utils/set-npm-tag-in-deps.ts:41-56 and the existing `should not change pkgJson` test',
    limits: 'A match is counted even if the entry already carries the newly published version.',
  },
  owns: [
    'src/utils/set-npm-tag-in-deps.ts#setNpmTagInDeps',
    'src/utils/set-npm-tag-in-deps.ts#adjustDeps',
  ],
  histories: [
    {
      manifest: {
        dependencies: { react: '^18.0.0' },
        devDependencies: { vitest: '^1.0.0' },
        peerDependencies: { react: '^18.0.0' },
      },
      packagesToInstall: ['pkg-a'],
      versions: { 'pkg-a': '1.0.0-secco-1' },
    },
    {
      // No dependency fields at all.
      manifest: { name: 'destination', private: true },
      packagesToInstall: ['pkg-a'],
      versions: { 'pkg-a': '1.0.0-secco-1' },
    },
    {
      // An empty install list.
      manifest: {
        dependencies: { 'pkg-a': '^1.0.0' },
      },
      packagesToInstall: [],
      versions: {},
    },
    {
      // Only a later field matches.
      manifest: {
        dependencies: { react: '^18.0.0' },
        devDependencies: { 'pkg-a': '^1.0.0' },
      },
      packagesToInstall: ['pkg-a'],
      versions: { 'pkg-a': '1.0.0-secco-1' },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawChanged, observations, expected),
})

const lawNoMutation = 'the input manifest is not mutated'

oracleProperty<History, Expected>({
  id: 'set-npm-tag-in-deps.input-immutable',
  law: {
    statement: '`setNpmTagInDeps` leaves the passed `packageJson` object — including its nested dependency maps — byte-for-byte unchanged and returns the adjusted manifest as a separate object.',
    authority: 'src/utils/set-npm-tag-in-deps.ts:42 ("Make a new object to avoid mutating the original package.json")',
    limits: 'Only JSON-representable values are compared.',
  },
  owns: [
    'src/utils/set-npm-tag-in-deps.ts#setNpmTagInDeps',
    'src/utils/set-npm-tag-in-deps.ts#adjustDeps',
  ],
  histories: [
    {
      manifest: {
        name: 'destination',
        dependencies: { 'pkg-a': '^1.0.0', 'react': '^18.0.0' },
        devDependencies: { 'pkg-a': '^1.0.0' },
        peerDependencies: { 'pkg-a': '^1.0.0' },
      },
      packagesToInstall: ['pkg-a'],
      versions: { 'pkg-a': '1.0.0-secco-1' },
    },
    {
      manifest: {
        dependencies: { 'pkg-a': '^1.0.0' },
        devDependencies: { 'pkg-b': '^2.0.0' },
      },
      packagesToInstall: ['pkg-b'],
      versions: { 'pkg-b': '2.0.0-secco-1' },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawNoMutation, observations, expected, true),
})

const lawOtherFields = 'unrelated manifest fields are preserved'

oracleProperty<History, Expected>({
  id: 'set-npm-tag-in-deps.other-fields',
  law: {
    statement: 'Top-level manifest fields other than the three dependency maps (`name`, `private`, `scripts`, …) are carried over unchanged in the returned manifest.',
    authority: 'src/utils/set-npm-tag-in-deps.ts:42-44',
    limits: 'Only the fields present in the sampled manifest are checked.',
  },
  owns: ['src/utils/set-npm-tag-in-deps.ts#setNpmTagInDeps'],
  histories: [
    {
      manifest: {
        name: 'destination',
        private: true,
        scripts: { test: 'vitest' },
        dependencies: { 'pkg-a': '^1.0.0' },
      },
      packagesToInstall: ['pkg-a'],
      versions: { 'pkg-a': '1.0.0-secco-1' },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawOtherFields, observations, expected),
})

const lawAdjust = '`adjustDeps` rewrites matching entries in place and reports the rewrite'

oracleProperty<History, Expected>({
  id: 'set-npm-tag-in-deps.adjust-deps',
  law: {
    statement: '`adjustDeps` sets every listed dependency whose name is in `packagesToInstall` to its newly published version, leaves other entries alone, and returns true exactly when it changed an entry (false for missing or non-matching maps).',
    authority: 'src/utils/set-npm-tag-in-deps.ts:21-39 and the existing `adjustDeps` tests',
    limits: 'The helper intentionally mutates the map it is given.',
  },
  owns: ['src/utils/set-npm-tag-in-deps.ts#adjustDeps'],
  histories: [
    {
      manifest: {
        dependencies: { 'pkg-a': '^1.0.0', 'pkg-b': '^2.0.0' },
      },
      packagesToInstall: ['pkg-a'],
      versions: { 'pkg-a': '1.0.0-secco-1' },
    },
    {
      manifest: {
        dependencies: { 'pkg-a': '^1.0.0' },
      },
      packagesToInstall: ['pkg-missing'],
      versions: { 'pkg-missing': '1.0.0-secco-1' },
    },
    {
      // No dependencies object at all.
      manifest: { name: 'destination' },
      packagesToInstall: ['pkg-a'],
      versions: { 'pkg-a': '1.0.0-secco-1' },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations) => {
    const adjustExpected = adjustField(
      history.manifest.dependencies,
      history.packagesToInstall,
      history.versions,
    )
    return differs('adjustDeps result', lawAdjust, observationOf(observations, 'adjustResult'), adjustExpected.changed)
      ?? differs('deps after adjustDeps', lawAdjust, observationOf(observations, 'adjustAfter'), history.manifest.dependencies ? adjustExpected.deps : undefined)
      ?? differs('adjustDeps threw', lawAdjust, observationOf(observations, 'adjustThrew'), undefined)
      ?? pass
  },
})

function checkAll(law: string, observations: ReadonlyArray<Observation>, expected: Expected, checkInput = false): Verdict {
  const result = observationOf(observations, 'result') as Pick<Expected, 'updated' | 'changed' | 'inputAfter'> | undefined
  return differs('updated manifest', law, result?.updated, expected.updated)
    ?? differs('changed flag', law, result?.changed, expected.changed)
    ?? (checkInput
      ? differs('input manifest after the call', law, result?.inputAfter, expected.inputAfter)
      : undefined)
    ?? differs('threw on valid input', law, observationOf(observations, 'threw'), undefined)
    ?? pass
}
