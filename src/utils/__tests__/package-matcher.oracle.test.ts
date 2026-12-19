import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import fc from 'fast-check'
import { relative } from 'pathe'
import { createPackageMatcher } from '../package-matcher'

interface History {
  /** Package paths in registration order; package names are derived from the index */
  packagePaths: Array<string>
  files: Array<string>
}

type Match = { packageName: string, packagePath: string } | null

const segment = fc.constantFrom('a', 'b', 'pkg', 'src', 'node_modules', 'a.b', '..a')
const dirPath = fc.array(segment, { minLength: 1, maxLength: 3 }).map(parts => `/repo/${parts.join('/')}`)

const history: fc.Arbitrary<History> = fc.record({
  packagePaths: fc.array(fc.tuple(dirPath, fc.boolean()).map(([path, slash]) => slash
    ? `${path}/`
    : path), { maxLength: 6 }),
  files: fc.array(fc.array(segment, { minLength: 1, maxLength: 5 }).map(parts => `/repo/${parts.join('/')}`), { minLength: 1, maxLength: 8 }),
})

function nameOf(index: number) {
  return `pkg-${index}`
}

function strip(path: string) {
  return path.endsWith('/')
    ? path.slice(0, -1)
    : path
}

/** Specification: the package whose directory is the longest ancestor of the file (or the file itself). Equal directories resolve to the first registered package. */
function closest(packagePaths: Array<string>, file: string): Match {
  let best: { index: number, length: number } | null = null
  packagePaths.forEach((path, index) => {
    const dir = strip(path)
    if ((file === dir || file.startsWith(`${dir}/`)) && (!best || dir.length > best.length))
      best = { index, length: dir.length }
  })
  if (!best)
    return null
  const { index } = best as { index: number }
  return {
    packageName: nameOf(index),
    packagePath: packagePaths[index],
  }
}

/** What the watcher did before: take the first registered package the file is inside of */
function legacy(packagePaths: Array<string>, file: string): Match {
  for (const [index, path] of packagePaths.entries()) {
    if (!relative(path, file).startsWith('..')) {
      return {
        packageName: nameOf(index),
        packagePath: path,
      }
    }
  }
  return null
}

function isNested(packagePaths: Array<string>) {
  const dirs = packagePaths.map(strip)
  return dirs.some((a, i) => dirs.some((b, j) => i !== j && (a === b || b.startsWith(`${a}/`))))
}

function drive({ packagePaths, files }: History, observe: (checkpoint: string, value: unknown) => void) {
  const match = createPackageMatcher(new Map(packagePaths.map((path, index) => [
    nameOf(index),
    path,
  ])))
  observe('matches', files.map(file => match(file) ?? null))
}

function observationOf(observations: ReadonlyArray<Observation>, checkpoint: string) {
  return observations.findLast(observation => observation.checkpoint === checkpoint)?.value
}

const lawClosest = 'a file belongs to its closest ancestor package'

oracleProperty<History, Array<Match>>({
  id: 'package-matcher.closest-ancestor',
  law: {
    statement: 'A file is matched to the package whose directory is the longest ancestor of the file (or the file path itself), ignoring trailing slashes. Two packages with the same directory resolve to the first one registered. A file outside every package has no match. Siblings whose names only share a prefix (`a` and `a.b`) never match each other.',
    authority: 'src/utils/package-matcher.ts and the watcher\'s package lookup in src/watcher.ts',
    limits: 'Paths are absolute POSIX paths, as chokidar reports them after pathe normalization.',
  },
  owns: ['src/utils/package-matcher.ts#createPackageMatcher'],
  histories: {
    arbitrary: history,
    runs: 200,
    fixedSeeds: [1, 2],
  },
  model: ({ packagePaths, files }) => files.map(file => closest(packagePaths, file)),
  driver: drive,
  check: (_history, observations, expected): Verdict =>
    differs('matched packages', lawClosest, observationOf(observations, 'matches'), expected) ?? pass,
})

const lawLegacy = 'without nested packages the match equals the previous linear scan'

oracleProperty<History, Array<Match>>({
  id: 'package-matcher.legacy-equivalence',
  law: {
    statement: 'When no package directory lies inside another, the matcher returns exactly what the previous linear `relative()` scan over all packages returned, so the speed-up changes no behavior for ordinary monorepos.',
    authority: 'The package lookup in src/watcher.ts before createPackageMatcher replaced it',
    limits: 'Package names starting with `..` are excluded, because the previous scan treated them as outside of their parent.',
  },
  owns: ['src/utils/package-matcher.ts#createPackageMatcher'],
  histories: {
    arbitrary: history.filter(({ packagePaths, files }) => !isNested(packagePaths) && ![
      ...packagePaths,
      ...files,
    ].some(path => path.includes('/..'))),
    runs: 200,
    fixedSeeds: [1, 2],
  },
  model: ({ packagePaths, files }) => files.map(file => legacy(packagePaths, file)),
  driver: drive,
  check: (_history, observations, expected): Verdict =>
    differs('matched packages', lawLegacy, observationOf(observations, 'matches'), expected) ?? pass,
})
