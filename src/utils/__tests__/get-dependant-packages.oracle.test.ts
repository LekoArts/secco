import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import { getDependantPackages } from '../get-dependant-packages'

interface History {
  packageName: string
  depTree: Record<string, Array<string>>
  initial?: Array<string>
}

interface Expected {
  packages: Array<string>
  sameSet: boolean
}

function expectedOf(history: History): Expected {
  const packages = new Set(history.initial ?? [])
  if (packages.has(history.packageName)) {
    return {
      packages: [...packages].sort(),
      sameSet: true,
    }
  }

  const visit = (name: string) => {
    if (packages.has(name))
      return
    packages.add(name)
    for (const dependant of history.depTree[name] ?? [])
      visit(dependant)
  }
  visit(history.packageName)

  return {
    packages: [...packages].sort(),
    sameSet: true,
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
  const depTree: Record<string, Set<string>> = Object.fromEntries(
    Object.entries(history.depTree).map(([name, dependants]) => [
      name,
      new Set(dependants),
    ]),
  )
  const providedSet = history.initial
    ? new Set(history.initial)
    : undefined

  try {
    const result = providedSet
      ? getDependantPackages({ packageName: history.packageName, depTree, packagesToPublish: providedSet })
      : getDependantPackages({ packageName: history.packageName, depTree })
    observe('result', {
      packages: [...result].sort(),
      sameSet: providedSet
        ? result === providedSet
        : true,
    })
  }
  catch (error) {
    observe('threw', error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error))
  }
}

const lawReachable = 'every package reachable through dependant edges is included'

oracleProperty<History, Expected>({
  id: 'get-dependant-packages.reachable',
  law: {
    statement: 'The returned set contains the start package and every package reachable from it by transitively following `depTree` dependant edges — and nothing else. Packages unrelated to the start are excluded.',
    authority: 'src/utils/get-dependant-packages.ts:12-23 and the existing deep-chain and multiple-dependants tests',
    limits: 'Edge sets are finite and acyclic in this law apart from the cycle law.',
  },
  owns: ['src/utils/get-dependant-packages.ts#getDependantPackages'],
  histories: [
    {
      packageName: 'package-a-dep1-dep1',
      depTree: {
        'package-a-dep1': ['package-a'],
        'package-a-dep1-dep1': ['package-a-dep1'],
        'not-related': ['also-not-related'],
      },
    },
    {
      // Diamond: both branches converge on the same dependant.
      packageName: 'package-d',
      depTree: {
        'package-b': ['package-a'],
        'package-c': ['package-a'],
        'package-d': ['package-b', 'package-c'],
      },
    },
    {
      // Start package without any dependants.
      packageName: 'leaf',
      depTree: {
        other: ['another'],
      },
    },
    {
      // Empty graph.
      packageName: 'lonely',
      depTree: {},
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawReachable, observations, expected),
})

const lawCycles = 'cycles terminate and each package appears once'

oracleProperty<History, Expected>({
  id: 'get-dependant-packages.cycles',
  law: {
    statement: 'A dependency cycle (including a self-loop) terminates and the returned set lists each package once.',
    authority: 'src/utils/get-dependant-packages.ts:8-10 and the existing circular-dependency test',
    limits: 'Only small cycles are sampled.',
  },
  owns: ['src/utils/get-dependant-packages.ts#getDependantPackages'],
  histories: [
    {
      packageName: 'package-a',
      depTree: {
        'package-a': ['package-b'],
        'package-b': ['package-a'],
      },
    },
    {
      packageName: 'self',
      depTree: {
        self: ['self'],
      },
    },
    {
      packageName: 'package-a',
      depTree: {
        'package-a': ['package-b', 'package-c'],
        'package-b': ['package-a'],
        'package-c': ['package-a'],
      },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawCycles, observations, expected),
})

const lawProvided = 'a provided set is extended in place and reuses its existing entries'

oracleProperty<History, Expected>({
  id: 'get-dependant-packages.provided-set',
  law: {
    statement: 'When `packagesToPublish` is passed, its existing entries are kept, newly reached packages are added to that same set, and the function returns the very same set instance. A start package that is already present is returned untouched without walking its dependants.',
    authority: 'src/utils/get-dependant-packages.ts:8-12 and the existing circular-dependency test (which relies on the early bail)',
    limits: 'Identity is observed as `result === providedSet`.',
  },
  owns: ['src/utils/get-dependant-packages.ts#getDependantPackages'],
  histories: [
    {
      packageName: 'package-a',
      initial: ['already-published', 'package-b'],
      depTree: {
        'package-a': ['package-b'],
        'package-b': ['package-c'],
        'package-c': [],
      },
    },
    {
      // Start package already present: dependants must not be added.
      packageName: 'package-a',
      initial: ['package-a'],
      depTree: {
        'package-a': ['package-b'],
        'package-b': ['package-c'],
      },
    },
    {
      // Empty provided set.
      packageName: 'package-a',
      initial: [],
      depTree: {
        'package-a': ['package-b'],
      },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawProvided, observations, expected),
})

function checkAll(law: string, observations: ReadonlyArray<Observation>, expected: Expected): Verdict {
  const result = observationOf(observations, 'result') as Expected | undefined
  return differs('returned packages', law, result?.packages, expected.packages)
    ?? differs('returned the provided set', law, result?.sameSet, expected.sameSet)
    ?? differs('threw on valid input', law, observationOf(observations, 'threw'), undefined)
    ?? pass
}
