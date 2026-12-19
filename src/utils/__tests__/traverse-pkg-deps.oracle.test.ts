import type { Observation, Verdict } from '@tanstack/oracles'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import { vi } from 'vitest'
import { logger } from '../logger'
import { traversePkgDeps } from '../traverse-pkg-deps'

/**
 * Oracle for `traversePkgDeps` (`src/utils/traverse-pkg-deps.ts`), which walks
 * the destination packages' source dependencies to build the set of packages
 * to watch and the dependant graph used for publish ordering.
 *
 * Approved scope: only `dependencies` are traversed. `peerDependencies`,
 * `optionalDependencies` and `devDependencies` entries are not followed; the
 * limit is stated in the relevant law.
 */

interface Deps {
  [name: string]: string
}

interface Manifest {
  dependencies?: Deps
  peerDependencies?: Deps
  optionalDependencies?: Deps
  devDependencies?: Deps
}

interface History {
  manifests: Record<string, Manifest | 'missing' | 'malformed'>
  sourcePackages: Array<string>
  packages: Array<string>
  initialDepTree?: Record<string, Array<string>>
}

interface Expected {
  seenPackages: Array<string>
  depTree: Record<string, Array<string>>
  errors: Array<string>
}

function sortedTree(tree: Record<string, Set<string>>): Record<string, Array<string>> {
  return Object.fromEntries(
    Object.entries(tree)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, dependants]) => [
        key,
        [...dependants].sort(),
      ]),
  )
}

/** The specification-level model: visit each package, record dependant edges, and recurse into new source dependencies. */
function expectedOf(history: History): Expected {
  const seenPackages = [...history.packages]
  const depTree: Record<string, Set<string>> = {}
  for (const [key, dependants] of Object.entries(history.initialDepTree ?? {}))
    depTree[key] = new Set(dependants)
  const errors: Array<string> = []
  const sourceSet = new Set(history.sourcePackages)

  const removeEverywhere = (name: string) => {
    for (let index = seenPackages.length - 1; index >= 0; index -= 1) {
      if (seenPackages[index] === name)
        seenPackages.splice(index, 1)
    }
  }

  const visit = (packageName: string) => {
    const manifest = history.manifests[packageName]
    if (!manifest || manifest === 'missing' || manifest === 'malformed') {
      errors.push(`"${packageName}" doesn't exist in source location`)
      removeEverywhere(packageName)
      return
    }

    const fromSource = Object.keys(manifest.dependencies ?? {}).filter(dep => sourceSet.has(dep))

    for (const dep of fromSource) {
      if (!depTree[dep])
        depTree[dep] = new Set()
      depTree[dep].add(packageName)
    }

    const newPackages = fromSource.filter(dep => !seenPackages.includes(dep))
    if (newPackages.length > 0) {
      seenPackages.push(...newPackages)
      for (const dep of fromSource)
        visit(dep)
    }
  }

  for (const packageName of history.packages)
    visit(packageName)

  return {
    seenPackages,
    depTree: sortedTree(depTree),
    errors,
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

async function drive(history: History, observe: (checkpoint: string, value: unknown) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'secco-oracle-traverse-'))
  const packageNamesToFilePath = new Map<string, string>()
  const errors: Array<string> = []

  const spy = vi.spyOn(logger, 'error').mockImplementation((...args: Array<unknown>) => {
    errors.push(String(args[0]))
  })

  try {
    for (const [packageName, manifest] of Object.entries(history.manifests)) {
      if (manifest === 'missing')
        continue
      const packageDir = join(dir, 'packages', packageName)
      await mkdir(packageDir, { recursive: true })
      await writeFile(
        join(packageDir, 'package.json'),
        manifest === 'malformed'
          ? '{not json'
          : JSON.stringify({ name: packageName, ...manifest }),
      )
      packageNamesToFilePath.set(packageName, packageDir)
    }

    const depTree: Record<string, Set<string>> = {}
    for (const [key, dependants] of Object.entries(history.initialDepTree ?? {}))
      depTree[key] = new Set(dependants)

    try {
      const result = traversePkgDeps({
        packages: history.packages,
        sourcePackages: history.sourcePackages,
        packageNamesToFilePath,
        depTree,
      })
      observe('result', {
        seenPackages: result.seenPackages,
        depTree: sortedTree(result.depTree),
      })
    }
    catch (error) {
      observe('threw', error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error))
    }

    observe('errors', errors)
  }
  finally {
    spy.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
}

const lawGraph = 'source dependencies are traversed transitively and recorded as dependant edges'

oracleProperty<History, Expected>({
  id: 'traverse-pkg-deps.graph',
  law: {
    statement: 'For every direct source-package dependency, `depTree` gains an edge from the dependency to the package that depends on it. Traversal follows those dependencies transitively and lists each visited package once in `seenPackages`; cycles and diamonds terminate.',
    authority: 'src/utils/traverse-pkg-deps.ts:38-61 and the existing deep-chain test',
    limits: 'Only `dependencies` are traversed; `peerDependencies`, `optionalDependencies` and `devDependencies` are ignored (see the field-scope law).',
  },
  owns: ['src/utils/traverse-pkg-deps.ts#traversePkgDeps'],
  histories: [
    {
      manifests: {
        'pkg-a': {
          dependencies: { 'pkg-b': '*', 'third-party': '^1.0.0' },
        },
        'pkg-b': {
          dependencies: { 'pkg-c': '*' },
        },
        'pkg-c': { dependencies: {} },
      },
      sourcePackages: ['pkg-a', 'pkg-b', 'pkg-c'],
      packages: ['pkg-a'],
    },
    {
      // Diamond plus a cycle back to the root.
      manifests: {
        'pkg-a': {
          dependencies: { 'pkg-b': '*', 'pkg-c': '*' },
        },
        'pkg-b': {
          dependencies: { 'pkg-d': '*' },
        },
        'pkg-c': {
          dependencies: { 'pkg-d': '*' },
        },
        'pkg-d': {
          dependencies: { 'pkg-a': '*' },
        },
      },
      sourcePackages: ['pkg-a', 'pkg-b', 'pkg-c', 'pkg-d'],
      packages: ['pkg-a'],
    },
    {
      // Two roots share a dependency.
      manifests: {
        'pkg-a': {
          dependencies: { 'pkg-shared': '*' },
        },
        'pkg-b': {
          dependencies: { 'pkg-shared': '*' },
        },
        'pkg-shared': { dependencies: {} },
      },
      sourcePackages: ['pkg-a', 'pkg-b', 'pkg-shared'],
      packages: ['pkg-a', 'pkg-b'],
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawGraph, observations, expected),
})

const lawMissing = 'a package that cannot be read is logged and excluded from seenPackages'

oracleProperty<History, Expected>({
  id: 'traverse-pkg-deps.unreadable-package',
  law: {
    statement: 'A package absent from `packageNamesToFilePath`, or whose manifest cannot be read, is logged as not existing in the source location and removed from `seenPackages`. This holds whether it was passed as an initial package or reached as a dependency.',
    authority: 'src/utils/traverse-pkg-deps.ts:21-38 and the existing test `handles deep dependency chains`',
    limits: 'The error message is checked as its first argument; the attached error object is not compared.',
  },
  owns: ['src/utils/traverse-pkg-deps.ts#traversePkgDeps'],
  histories: [
    {
      // Missing package reached only through the graph.
      manifests: {
        'pkg-a': {
          dependencies: { 'pkg-b': '*' },
        },
      },
      sourcePackages: ['pkg-a', 'pkg-b'],
      packages: ['pkg-a'],
    },
    {
      // Malformed manifest reached only through the graph.
      manifests: {
        'pkg-a': {
          dependencies: { 'pkg-b': '*' },
        },
        'pkg-b': 'malformed',
      },
      sourcePackages: ['pkg-a', 'pkg-b'],
      packages: ['pkg-a'],
    },
    {
      // Missing initial package.
      manifests: {
        'pkg-a': { dependencies: {} },
      },
      sourcePackages: ['pkg-a', 'missing'],
      packages: ['pkg-a', 'missing'],
    },
    {
      // A missing initial package listed twice.
      manifests: {
        'pkg-a': { dependencies: {} },
      },
      sourcePackages: ['pkg-a', 'missing'],
      packages: ['pkg-a', 'missing', 'missing'],
    },
    {
      // A missing package is the first entry in seenPackages.
      manifests: {
        'pkg-a': { dependencies: {} },
      },
      sourcePackages: ['pkg-a', 'missing'],
      packages: ['missing', 'pkg-a'],
    },
    {
      // A missing package reached from two siblings.
      manifests: {
        'pkg-a': {
          dependencies: { 'pkg-b': '*', 'pkg-c': '*' },
        },
        'pkg-b': {
          dependencies: { 'pkg-missing': '*' },
        },
        'pkg-c': {
          dependencies: { 'pkg-missing': '*' },
        },
      },
      sourcePackages: [
        'pkg-a',
        'pkg-b',
        'pkg-c',
        'pkg-missing',
      ],
      packages: ['pkg-a'],
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawMissing, observations, expected),
})

const lawFields = 'only `dependencies` are traversed'

oracleProperty<History, Expected>({
  id: 'traverse-pkg-deps.dependencies-only',
  law: {
    statement: 'Source packages declared in `peerDependencies`, `optionalDependencies` or `devDependencies` are not traversed and add no dependant edge; only `dependencies` counts.',
    authority: 'approved scope: the traversal follows install-time dependencies of the package being copied',
    limits: 'Deliberate limitation: a source package that is only an optional dependency is not synced.',
  },
  owns: ['src/utils/traverse-pkg-deps.ts#traversePkgDeps'],
  histories: [
    {
      manifests: {
        'pkg-a': {
          dependencies: {},
          peerDependencies: { 'pkg-peer': '*' },
          optionalDependencies: { 'pkg-optional': '*' },
          devDependencies: { 'pkg-dev': '*' },
        },
        'pkg-peer': { dependencies: {} },
        'pkg-optional': { dependencies: {} },
        'pkg-dev': { dependencies: {} },
      },
      sourcePackages: [
        'pkg-a',
        'pkg-peer',
        'pkg-optional',
        'pkg-dev',
      ],
      packages: ['pkg-a'],
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawFields, observations, expected),
})

const lawTree = 'an existing depTree is extended, not replaced'

oracleProperty<History, Expected>({
  id: 'traverse-pkg-deps.existing-tree',
  law: {
    statement: 'A `depTree` passed in keeps its existing edges while new dependant edges are added.',
    authority: 'src/utils/traverse-pkg-deps.ts:44',
    limits: 'Only one pre-existing edge is sampled.',
  },
  owns: ['src/utils/traverse-pkg-deps.ts#traversePkgDeps'],
  histories: [
    {
      manifests: {
        'pkg-a': {
          dependencies: { 'pkg-b': '*' },
        },
        'pkg-b': { dependencies: {} },
      },
      sourcePackages: ['pkg-a', 'pkg-b'],
      packages: ['pkg-a'],
      initialDepTree: {
        'pkg-b': ['existing-dependant'],
      },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawTree, observations, expected),
})

const lawLeaf = 'a package without source dependencies is still visited'

oracleProperty<History, Expected>({
  id: 'traverse-pkg-deps.leaf-package',
  law: {
    statement: 'A package with no source-package dependencies is listed in `seenPackages`, adds no edges, and logs nothing.',
    authority: 'src/utils/traverse-pkg-deps.ts:15-18',
    limits: 'Only whole-number package counts are sampled.',
  },
  owns: ['src/utils/traverse-pkg-deps.ts#traversePkgDeps'],
  histories: [
    {
      manifests: {
        'pkg-a': { dependencies: {} },
      },
      sourcePackages: ['pkg-a'],
      packages: ['pkg-a'],
    },
    {
      manifests: {
        'pkg-a': {
          dependencies: { 'third-party': '^1.0.0' },
        },
      },
      sourcePackages: ['pkg-a'],
      packages: ['pkg-a'],
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawLeaf, observations, expected),
})

function checkAll(law: string, observations: ReadonlyArray<Observation>, expected: Expected): Verdict {
  const result = observationOf(observations, 'result') as Expected | undefined
  return differs('seenPackages', law, result?.seenPackages, expected.seenPackages)
    ?? differs('depTree', law, result?.depTree, expected.depTree)
    ?? differs('errors', law, observationOf(observations, 'errors'), expected.errors)
    ?? differs('threw on valid input', law, observationOf(observations, 'threw'), undefined)
    ?? pass
}
