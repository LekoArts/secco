import type { Observation, Verdict } from '@tanstack/oracles'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { differs, oracleProperty, pass } from '@tanstack/oracles'
import { vi } from 'vitest'
import { NPM_DIST_TAG } from '../../constants'
/**
 * Oracle for `checkDepsChanges` (`src/utils/check-deps-changes.ts`), the
 * function that decides whether a destination needs a republish to the local
 * registry after its source `package.json` changed.
 *
 * Approved scope decision (2026-12-04): only `dependencies` decide a
 * republish. `peerDependencies`, `optionalDependencies` and `devDependencies`
 * are deliberately not compared, so changes there return `didDepsChange:
 * false`; the limit is stated in the relevant laws.
 */
import { checkDepsChanges, difference } from '../check-deps-changes'

import { logger } from '../logger'

type Deps = Record<string, string>

interface History {
  installedDeps?: Deps
  sourceDeps?: Deps
  sourceExtra?: Record<string, unknown>
  installedExtra?: Record<string, unknown>
  sourcePackages?: ReadonlyArray<string>
  isInitialScan?: boolean
  installed?: boolean
  ignoredMatch?: boolean
  ignoredMismatch?: boolean
  ignoredUndefined?: boolean
  missingSource?: boolean
  unpkgFails?: boolean
  unpkgFailsNonError?: boolean
  unpkgStatus?: number
  unpkgUndefined?: boolean
  unpkgManifest?: Deps
}

interface Expected {
  didDepsChange: boolean
  pkgNotInstalled: boolean
  logLines: ReadonlyArray<string>
  warns: ReadonlyArray<string>
  infos: ReadonlyArray<string>
  fetchUrl?: string
}

const SOURCE_PACKAGES = ['pkg-b'] as const

/** The specification-level model of the republish decision. */
function expectedOf(history: History): Expected {
  const installed = history.installed ?? true
  const isInitialScan = history.isInitialScan ?? true
  const sourcePackages = history.sourcePackages ?? SOURCE_PACKAGES
  const empty: Expected = {
    didDepsChange: false,
    pkgNotInstalled: !installed,
    logLines: [],
    warns: [],
    infos: [],
    fetchUrl: undefined,
  }
  const unpkgUrl = 'https://unpkg.com/pkg-a@latest/package.json'

  if (!installed && !isInitialScan) {
    return {
      ...empty,
      infos: [`\`pkg-a\` does not seem to be installed. Restart secco to publish it.`],
    }
  }

  if (!installed && history.unpkgFails) {
    return {
      ...empty,
      didDepsChange: true,
      warns: ['`pkg-a` does not seem to be installed and is also not published on npm. Error: offline'],
      fetchUrl: unpkgUrl,
    }
  }

  if (!installed && history.unpkgFailsNonError) {
    return {
      ...empty,
      didDepsChange: true,
      fetchUrl: unpkgUrl,
    }
  }

  if (!installed && (history.unpkgStatus !== undefined || history.unpkgUndefined)) {
    return {
      ...empty,
      didDepsChange: true,
      warns: [`\`pkg-a\` does not seem to be installed and is also not published on npm. Error: No response or Non-200 response from ${unpkgUrl}`],
      fetchUrl: unpkgUrl,
    }
  }

  if (history.missingSource || history.ignoredMatch)
    return empty

  const installedDeps = history.unpkgManifest ?? history.installedDeps ?? {}
  const sourceDeps = history.sourceDeps ?? {}
  const keys = [
    ...new Set([
      ...Object.keys(sourceDeps),
      ...Object.keys(installedDeps),
    ]),
  ]

  let needsPublishing = false
  let isPublishing = false
  const lines: Array<string> = []

  for (const key of keys) {
    if (sourceDeps[key] === installedDeps[key])
      continue

    if (sourceDeps[key] === NPM_DIST_TAG) {
      isPublishing = true
      continue
    }

    if (installedDeps[key] === NPM_DIST_TAG)
      continue

    if (sourceDeps[key]?.startsWith('workspace:') || sourceDeps[key]?.startsWith('catalog:'))
      continue

    if (installedDeps[key] && sourceDeps[key]) {
      if (!sourcePackages.includes(key)) {
        lines.push(` - \`${key}\` changed version from ${installedDeps[key]} to ${sourceDeps[key]}`)
        needsPublishing = true
      }
    }
    else if (sourceDeps[key]) {
      lines.push(` - \`${key}@${sourceDeps[key]}\` was added`)
      needsPublishing = true
    }
    else {
      lines.push(` - \`${key}@${installedDeps[key]}\` was removed`)
    }
  }

  if (isPublishing || lines.length === 0) {
    return {
      ...empty,
      fetchUrl: history.unpkgManifest ? unpkgUrl : undefined,
    }
  }

  return {
    ...empty,
    didDepsChange: needsPublishing,
    logLines: [`Dependencies of \`pkg-a\` changed:\n${lines.join('\n')}`],
    fetchUrl: history.unpkgManifest ? unpkgUrl : undefined,
    infos: isInitialScan
      ? [`Will ${needsPublishing ? '' : 'not '}publish to local registry.`]
      : [],
    warns: isInitialScan
      ? []
      : [`Installation of dependencies after initial scan is not supported in secco.${needsPublishing ? ' Restart secco to install them.' : ''}`],
  }
}

function labelOf(history: History) {
  return JSON.stringify({
    installed: history.installedDeps,
    source: history.sourceDeps,
    extra: history.sourceExtra ?? {},
    flags: {
      initial: history.isInitialScan ?? true,
      installed: history.installed ?? true,
      ignored: history.ignoredMatch ?? false,
      ignoredMismatch: history.ignoredMismatch ?? false,
      ignoredUndefined: history.ignoredUndefined ?? false,
      missingSource: history.missingSource ?? false,
      unpkgFails: history.unpkgFails ?? false,
      unpkgFailsNonError: history.unpkgFailsNonError ?? false,
      unpkgStatus: history.unpkgStatus ?? null,
      unpkgUndefined: history.unpkgUndefined ?? false,
      unpkgManifest: history.unpkgManifest ?? null,
    },
  })
}

function observationOf(observations: ReadonlyArray<Observation>, checkpoint: string) {
  for (let i = observations.length - 1; i >= 0; i -= 1) {
    if (observations[i].checkpoint === checkpoint)
      return observations[i].value
  }
  return undefined
}

async function drive(history: History, observe: (checkpoint: string, value: unknown) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'secco-oracle-check-deps-'))
  const nodeDir = join(dir, 'node_modules', 'pkg-a')
  const sourceDir = join(dir, 'packages', 'pkg-a')
  const sourcePath = join(sourceDir, 'package.json')
  const logs: Array<{ level: string, message: string }> = []

  const spies = [
    vi.spyOn(logger, 'log').mockImplementation((message: unknown) => {
      logs.push({
        level: 'log',
        message: String(message),
      })
    }),
    vi.spyOn(logger, 'info').mockImplementation((message: unknown) => {
      logs.push({
        level: 'info',
        message: String(message),
      })
    }),
    vi.spyOn(logger, 'warn').mockImplementation((message: unknown) => {
      logs.push({
        level: 'warn',
        message: String(message),
      })
    }),
  ]

  try {
    await mkdir(sourceDir, { recursive: true })
    const sourceString = JSON.stringify({
      name: 'pkg-a',
      version: '1.0.0',
      dependencies: history.sourceDeps,
      ...history.sourceExtra,
    })
    await writeFile(sourcePath, sourceString)

    if (history.installed !== false) {
      await mkdir(nodeDir, { recursive: true })
      await writeFile(join(nodeDir, 'package.json'), JSON.stringify({
        name: 'pkg-a',
        version: '1.0.0',
        dependencies: history.installedDeps,
        ...history.installedExtra,
      }))
    }

    if (history.unpkgFails) {
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        observe('fetchUrl', String(url))
        throw new Error('offline')
      }))
    }

    if (history.unpkgFailsNonError) {
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        observe('fetchUrl', String(url))
        // eslint-disable-next-line no-throw-literal -- exercising a non-Error rejection
        throw 'offline'
      }))
    }

    if (history.unpkgStatus !== undefined || history.unpkgUndefined || history.unpkgManifest) {
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        observe('fetchUrl', String(url))
        if (history.unpkgUndefined)
          return undefined
        if (history.unpkgStatus !== undefined && history.unpkgStatus !== 200) {
          return {
            status: history.unpkgStatus,
            json: async () => null,
          }
        }
        return {
          status: 200,
          json: async () => ({ name: 'pkg-a', version: '1.0.0', dependencies: history.unpkgManifest }),
        }
      }))
    }

    const packageNamesToFilePath = new Map<string, string>(history.missingSource
      ? []
      : [
          ['pkg-a', sourceDir],
        ])

    const ignoredPackageJson = new Map<string, Array<string> | undefined>()
    if (history.ignoredMatch)
      ignoredPackageJson.set('pkg-a', [sourceString])
    if (history.ignoredMismatch)
      ignoredPackageJson.set('pkg-a', ['{"name":"pkg-a","version":"0.0.0"}'])
    if (history.ignoredUndefined)
      ignoredPackageJson.set('pkg-a', undefined)

    try {
      const result = await checkDepsChanges({
        nodeModulesFilePath: join(nodeDir, 'package.json'),
        packageName: 'pkg-a',
        sourcePackages: [
          ...(history.sourcePackages ?? SOURCE_PACKAGES),
        ],
        ignoredPackageJson: ignoredPackageJson as Map<string, Array<string>>,
        packageNamesToFilePath,
        isInitialScan: history.isInitialScan ?? true,
      })
      observe('result', result)
    }
    catch (error) {
      observe('threw', error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error))
    }

    observe('logs', logs)
  }
  finally {
    spies.forEach(spy => spy.mockRestore())
    vi.unstubAllGlobals()
    await rm(dir, { recursive: true, force: true })
  }
}

function checkResult(law: string, observations: ReadonlyArray<Observation>, expected: Expected): Verdict | undefined {
  const result = observationOf(observations, 'result') as { didDepsChange?: unknown, pkgNotInstalled?: unknown } | undefined
  return differs('result.didDepsChange', law, result?.didDepsChange, expected.didDepsChange)
    ?? differs('result.pkgNotInstalled', law, result?.pkgNotInstalled, expected.pkgNotInstalled)
    ?? undefined
}

function logsOf(observations: ReadonlyArray<Observation>) {
  return (observationOf(observations, 'logs') ?? []) as ReadonlyArray<{ level: string, message: string }>
}

function messagesAt(observations: ReadonlyArray<Observation>, level: string) {
  return logsOf(observations).filter(log => log.level === level).map(log => log.message)
}

function checkLogs(law: string, observations: ReadonlyArray<Observation>, expected: Expected): Verdict | undefined {
  return differs('logged changes', law, messagesAt(observations, 'log'), expected.logLines)
    ?? differs('logged warnings', law, messagesAt(observations, 'warn'), expected.warns)
    ?? differs('logged info', law, messagesAt(observations, 'info'), expected.infos)
    ?? undefined
}

function checkAll(law: string, observations: ReadonlyArray<Observation>, expected: Expected): Verdict {
  // A production call that throws on a valid manifest is itself a violation;
  // recording it keeps the mutant from being reported as a crash.
  return checkResult(law, observations, expected)
    ?? differs('threw on valid input', law, observationOf(observations, 'threw'), undefined)
    ?? differs('unpkg url', law, observationOf(observations, 'fetchUrl'), expected.fetchUrl)
    ?? checkLogs(law, observations, expected)
    ?? pass
}

/* ------------------------------------------------------------------------- */
/* Law 1: a third-party version change republishes.                           */
/* ------------------------------------------------------------------------- */

const lawVersion = 'a third-party dependency version change sets didDepsChange and is logged'

oracleProperty<History, Expected>({
  id: 'check-deps-changes.third-party-version-change',
  law: {
    statement: 'When an installed third-party dependency has a different version in the source manifest, the result has `didDepsChange: true` and the changelog names the old and new versions.',
    authority: 'src/utils/check-deps-changes.ts:146-157 and the existing test `should detect version changes for third-party packages`',
    limits: 'Only `dependencies` are compared (approved 2026-12-04).',
  },
  owns: ['src/utils/check-deps-changes.ts#checkDepsChanges'],
  histories: [
    {
      installedDeps: { lodash: '4.17.20', react: '18.0.0' },
      sourceDeps: { lodash: '4.17.21', react: '18.0.0' },
    },
    {
      installedDeps: { '@scope/pkg': '1.0.0' },
      sourceDeps: { '@scope/pkg': '2.0.0' },
    },
    {
      installedDeps: { lodash: '1.0.0', react: '18.0.0' },
      sourceDeps: { lodash: '2.0.0', react: '19.0.0' },
    },
    {
      installedDeps: { lodash: '1.0.0' },
      sourceDeps: { lodash: '2.0.0' },
      isInitialScan: false,
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawVersion, observations, expected),
})

/* ------------------------------------------------------------------------- */
/* Law 2: source-package version changes do not republish.                     */
/* ------------------------------------------------------------------------- */

const lawSourcePackage = 'a version change of a package from the source repository does not republish'

oracleProperty<History, Expected>({
  id: 'check-deps-changes.source-package-version-change',
  law: {
    statement: 'When the only changed dependency is listed in `sourcePackages`, the result is `didDepsChange: false` and no changelog is logged, because that package is synced on its own.',
    authority: 'src/utils/check-deps-changes.ts:150-157 and the existing test `should ignore version changes for source packages`',
    limits: 'Only version changes of existing entries; an added or removed source package is not covered here.',
  },
  owns: ['src/utils/check-deps-changes.ts#checkDepsChanges'],
  histories: [
    {
      installedDeps: { 'pkg-b': '1.0.0' },
      sourceDeps: { 'pkg-b': '2.0.0' },
    },
    {
      installedDeps: { 'pkg-b': '1.0.0', 'lodash': '1.0.0' },
      sourceDeps: { 'pkg-b': '2.0.0', 'lodash': '1.0.0' },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawSourcePackage, observations, expected),
})

/* ------------------------------------------------------------------------- */
/* Law 3: added dependencies republish.                                       */
/* ------------------------------------------------------------------------- */

const lawAdded = 'an added dependency sets didDepsChange and is logged as added'

oracleProperty<History, Expected>({
  id: 'check-deps-changes.added-dependency',
  law: {
    statement: 'When the source manifest has a dependency the installed manifest lacks, the result has `didDepsChange: true` and the changelog says it was added.',
    authority: 'src/utils/check-deps-changes.ts:158-161 and the existing test `should detect added dependencies`',
    limits: 'Only `dependencies` are compared (approved 2026-12-04).',
  },
  owns: ['src/utils/check-deps-changes.ts#checkDepsChanges'],
  histories: [
    {
      installedDeps: { lodash: '4.17.21' },
      sourceDeps: { lodash: '4.17.21', react: '18.0.0' },
    },
    {
      installedDeps: {},
      sourceDeps: { '@scope/pkg': '1.0.0' },
    },
    {
      sourceDeps: { lodash: '4.17.21' },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawAdded, observations, expected),
})

/* ------------------------------------------------------------------------- */
/* Law 4: removed dependencies do not republish.                              */
/* ------------------------------------------------------------------------- */

const lawRemoved = 'a removed dependency does not set didDepsChange but is logged as removed'
oracleProperty<History, Expected>({
  id: 'check-deps-changes.removed-dependency',
  law: {
    statement: 'When the installed manifest has a dependency the source manifest lacks, the result is `didDepsChange: false` and the changelog says it was removed.',
    authority: 'src/utils/check-deps-changes.ts:162-165 and the existing test `should detect removed dependencies`',
    limits: 'Only `dependencies` are compared (approved 2026-12-04).',
  },
  owns: ['src/utils/check-deps-changes.ts#checkDepsChanges'],
  histories: [
    {
      installedDeps: { lodash: '4.17.21', react: '18.0.0' },
      sourceDeps: { lodash: '4.17.21' },
    },
    {
      installedDeps: { lodash: '4.17.21' },
      sourceDeps: {},
    },
    {
      installedDeps: { lodash: '4.17.21' },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawRemoved, observations, expected),
})

/* ------------------------------------------------------------------------- */
/* Law 5: secco dist-tag entries are ignored.                                 */
/* ------------------------------------------------------------------------- */

const lawDistTag = 'a `secco` dist-tag entry on either side is ignored'

oracleProperty<History, Expected>({
  id: 'check-deps-changes.secco-dist-tag-ignored',
  law: {
    statement: 'When the changed entry is the `secco` dist tag in either manifest, it is ignored: no changelog and `didDepsChange: false`. A source entry with the tag marks the run as mid-publish, which also suppresses the changelog.',
    authority: 'src/utils/check-deps-changes.ts:127-137 and the existing test `should ignore NPM_DIST_TAG dependencies`',
    limits: 'A genuine change next to a `secco` tag is suppressed too; that mid-publish reading is part of the law.',
  },
  owns: ['src/utils/check-deps-changes.ts#checkDepsChanges'],
  histories: [
    {
      installedDeps: { lodash: '4.17.20' },
      sourceDeps: { lodash: NPM_DIST_TAG },
    },
    {
      installedDeps: { lodash: NPM_DIST_TAG },
      sourceDeps: { lodash: '4.17.21' },
    },
    {
      installedDeps: { lodash: '4.17.20', react: '18.0.0' },
      sourceDeps: { lodash: NPM_DIST_TAG, react: '18.0.0' },
    },
    {
      // A real change next to the publish marker is suppressed too.
      installedDeps: { lodash: '4.17.20', react: '18.0.0' },
      sourceDeps: { lodash: NPM_DIST_TAG, react: '19.0.0' },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawDistTag, observations, expected),
})

/* ------------------------------------------------------------------------- */
/* Law 6: workspace and catalog specifiers are ignored.                       */
/* ------------------------------------------------------------------------- */

const lawProtocols = 'a source `workspace:` or `catalog:` specifier is ignored'

oracleProperty<History, Expected>({
  id: 'check-deps-changes.workspace-catalog-ignored',
  law: {
    statement: 'When the source dependency uses a `workspace:` or `catalog:` specifier, the difference against the installed manifest is ignored: no changelog and `didDepsChange: false`.',
    authority: 'src/utils/check-deps-changes.ts:139-144 and the existing tests `should ignore workspace: protocol dependencies` and `should ignore catalog: protocol dependencies`',
    limits: 'The catalogue form is sampled as `catalog:` and `catalog:react`; only `dependencies` are compared.',
  },
  owns: ['src/utils/check-deps-changes.ts#checkDepsChanges'],
  histories: [
    {
      installedDeps: { 'my-lib': '1.0.0' },
      sourceDeps: { 'my-lib': 'workspace:*' },
    },
    {
      installedDeps: { 'my-lib': '1.0.0' },
      sourceDeps: { 'my-lib': 'workspace:^' },
    },
    {
      installedDeps: { 'my-lib': '1.0.0' },
      sourceDeps: { 'my-lib': 'catalog:' },
    },
    {
      installedDeps: { 'my-lib': '1.0.0' },
      sourceDeps: { 'my-lib': 'catalog:react' },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawProtocols, observations, expected),
})

/* ------------------------------------------------------------------------- */
/* Law 7: equal manifests do not republish and log nothing.                   */
/* ------------------------------------------------------------------------- */

const lawEqual = 'equal dependency manifests return without logging or republishing'

oracleProperty<History, Expected>({
  id: 'check-deps-changes.equal-manifests',
  law: {
    statement: 'When source and installed `dependencies` are equal, the result is `didDepsChange: false` and nothing is logged.',
    authority: 'src/utils/check-deps-changes.ts:111-113 and the existing test `should return false when dependencies are equal`',
    limits: 'Both manifests are objects; a missing `dependencies` field is treated as an empty object.',
  },
  owns: ['src/utils/check-deps-changes.ts#checkDepsChanges'],
  histories: [
    {
      installedDeps: { lodash: '4.17.21' },
      sourceDeps: { lodash: '4.17.21' },
    },
    { installedDeps: {}, sourceDeps: {} },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawEqual, observations, expected),
})

/* ------------------------------------------------------------------------- */
/* Law 8: peer, optional and dev dependencies do not decide a republish.      */
/* ------------------------------------------------------------------------- */

const lawLimit = 'only `dependencies` decide a republish'
oracleProperty<History, Expected>({
  id: 'check-deps-changes.non-dependency-fields-ignored',
  law: {
    statement: 'Changes in `peerDependencies`, `optionalDependencies` or `devDependencies` do not set `didDepsChange` and are not logged; only `dependencies` are compared.',
    authority: 'approved scope decision on 2026-12-04: dependencies-only is intended',
    limits: 'This is a deliberate limitation, not a promise that the published manifest is unchanged in those fields.',
  },
  owns: ['src/utils/check-deps-changes.ts#checkDepsChanges'],
  histories: [
    {
      installedDeps: { lodash: '1.0.0' },
      sourceDeps: { lodash: '1.0.0' },
      installedExtra: {
        peerDependencies: { react: '^18.0.0' },
      },
      sourceExtra: {
        peerDependencies: { react: '^19.0.0' },
      },
    },
    {
      installedDeps: { lodash: '1.0.0' },
      sourceDeps: { lodash: '1.0.0' },
      installedExtra: {
        optionalDependencies: { fsevents: '1.0.0' },
      },
      sourceExtra: {
        optionalDependencies: { fsevents: '2.0.0' },
      },
    },
    {
      installedDeps: { lodash: '1.0.0' },
      sourceDeps: { lodash: '1.0.0' },
      installedExtra: {
        devDependencies: { vitest: '1.0.0' },
      },
      sourceExtra: {
        devDependencies: { vitest: '2.0.0' },
      },
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawLimit, observations, expected),
})

/* ------------------------------------------------------------------------- */
/* Law 9: an ignored package.json returns early.                              */
/* ------------------------------------------------------------------------- */

const lawIgnored = 'an exact ignored package.json suppresses the comparison'
oracleProperty<History, Expected>({
  id: 'check-deps-changes.ignored-package-json',
  law: {
    statement: 'When the source package.json content is listed in `ignoredPackageJson`, the result is `didDepsChange: false` and nothing is logged, even if the dependencies differ.',
    authority: 'src/utils/check-deps-changes.ts:95-104 and the existing test `should handle ignored package.json`',
    limits: 'Only an exact string match of the whole source manifest is ignored.',
  },
  owns: ['src/utils/check-deps-changes.ts#checkDepsChanges'],
  histories: [
    {
      installedDeps: { lodash: '1.0.0' },
      sourceDeps: { lodash: '2.0.0' },
      ignoredMatch: true,
    },
    {
      // A stale recorded manifest does not suppress the comparison.
      installedDeps: { lodash: '1.0.0' },
      sourceDeps: { lodash: '2.0.0' },
      ignoredMismatch: true,
    },
    {
      // The package can be present in the map with no recorded string.
      installedDeps: { lodash: '1.0.0' },
      sourceDeps: { lodash: '2.0.0' },
      ignoredUndefined: true,
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawIgnored, observations, expected),
})

/* ------------------------------------------------------------------------- */
/* Law 10: a source package missing from the map returns false.               */
/* ------------------------------------------------------------------------- */

const lawMissing = 'a package missing from packageNamesToFilePath returns without republishing'
oracleProperty<History, Expected>({
  id: 'check-deps-changes.missing-source-package',
  law: {
    statement: 'When the package is not in `packageNamesToFilePath`, the result is `didDepsChange: false` and nothing is logged.',
    authority: 'src/utils/check-deps-changes.ts:83-90 and the existing test `should return early when source package is not found`',
    limits: 'The installed manifest must exist; the not-installed paths are separate laws.',
  },
  owns: ['src/utils/check-deps-changes.ts#checkDepsChanges'],
  histories: [
    {
      installedDeps: { lodash: '1.0.0' },
      sourceDeps: { lodash: '2.0.0' },
      missingSource: true,
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawMissing, observations, expected),
})

/* ------------------------------------------------------------------------- */
/* Law 11: the not-installed paths.                                           */
/* ------------------------------------------------------------------------- */

const lawNotInstalled = 'the not-installed paths decide by scan phase and npm availability'
oracleProperty<History, Expected>({
  id: 'check-deps-changes.not-installed',
  law: {
    statement: 'When the package is not installed after the initial scan, the result is `didDepsChange: false` and it says to restart. During the initial scan it is compared against the unpkg manifest at the exact version URL; if unpkg cannot supply a manifest, the result is `didDepsChange: true` so the package is published. A non-Error rejection stays silent.',
    authority: 'src/utils/check-deps-changes.ts:42-81 and the existing tests `should return early when package is not installed after initial scan`, `should fetch from unpkg during initial scan` and `should handle unpkg fetch failure`',
    limits: 'The unpkg URL is fixed to `pkg-a@latest` because `pkg-a` is not a dependency of this repository; the fixture name is test-only.',
  },
  owns: ['src/utils/check-deps-changes.ts#checkDepsChanges'],
  histories: [
    {
      installedDeps: {},
      sourceDeps: { lodash: '1.0.0' },
      installed: false,
      isInitialScan: false,
    },
    {
      installedDeps: {},
      sourceDeps: { lodash: '1.0.0' },
      installed: false,
      isInitialScan: true,
      unpkgFails: true,
    },
    {
      // unpkg has the package, with a different version.
      sourceDeps: { lodash: '1.0.0' },
      installed: false,
      isInitialScan: true,
      unpkgManifest: { lodash: '2.0.0' },
    },
    {
      // unpkg has the package with matching dependencies.
      sourceDeps: { lodash: '1.0.0' },
      installed: false,
      isInitialScan: true,
      unpkgManifest: { lodash: '1.0.0' },
    },
    {
      // unpkg returns a non-200 response.
      sourceDeps: { lodash: '1.0.0' },
      installed: false,
      isInitialScan: true,
      unpkgStatus: 404,
    },
    {
      // fetch returned nothing at all.
      sourceDeps: { lodash: '1.0.0' },
      installed: false,
      isInitialScan: true,
      unpkgUndefined: true,
    },
    {
      // fetch rejected with a non-Error value.
      sourceDeps: { lodash: '1.0.0' },
      installed: false,
      isInitialScan: true,
      unpkgFailsNonError: true,
    },
  ],
  label: labelOf,
  model: expectedOf,
  driver: drive,
  check: (history, observations, expected) => checkAll(lawNotInstalled, observations, expected),
})

/* ------------------------------------------------------------------------- */
/* Law 12: `difference` reports changed leaves and recurses into objects.    */
/* ------------------------------------------------------------------------- */

interface DifferenceHistory {
  object: Record<string, unknown>
  base: Record<string, unknown>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sameValue(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function differenceModel(history: DifferenceHistory) {
  const changes = (object: Record<string, unknown>, base: Record<string, unknown>): Record<string, unknown> => {
    const result: Record<string, unknown> = {}
    for (const key of Object.keys(object)) {
      const value = object[key]
      const baseValue = base[key]
      if (sameValue(value, baseValue))
        continue
      result[key] = isPlainObject(value) && isPlainObject(baseValue)
        ? changes(value, baseValue)
        : value
    }
    return result
  }
  return changes(history.object, history.base)
}

function driveDifference(history: DifferenceHistory, observe: (checkpoint: string, value: unknown) => void) {
  observe('difference', difference(history.object, history.base))
}

const lawDifference = '`difference` reports changed leaves and recurses only when both values are objects'

oracleProperty<DifferenceHistory, Record<string, unknown>>({
  id: 'check-deps-changes.difference',
  law: {
    statement: 'For every top-level key whose value differs, the result contains that key: the raw value when either side is not an object, and a recursively computed nested diff when both are objects. Equal keys are absent.',
    authority: 'src/utils/check-deps-changes.ts:11-23 and the existing `difference` tests',
    limits: 'Only plain objects are sampled; removals (keys absent from the first argument) are not reported and are handled by calling `difference` in both directions.',
  },
  owns: ['src/utils/check-deps-changes.ts#difference'],
  histories: [
    {
      object: {
        a: { b: 1, c: 2 },
      },
      base: {
        a: { b: 1 },
      },
    },
    {
      object: {
        a: { b: 1 },
      },
      base: {
        a: { b: 2 },
      },
    },
    {
      object: {
        a: { b: 1 },
      },
      base: { a: 'x' },
    },
    {
      object: { a: 'x' },
      base: {
        a: { b: 1 },
      },
    },
    {
      object: {
        a: {
          b: { c: 1, d: 2 },
        },
      },
      base: {
        a: {
          b: { c: 1 },
        },
      },
    },
    {
      object: {
        a: { b: 1 },
      },
      base: {
        a: { b: 1 },
        c: 2,
      },
    },
  ],
  label: history => JSON.stringify(history),
  model: differenceModel,
  driver: driveDifference,
  check: (history, observations, expected) => differs(
    'difference result',
    lawDifference,
    observationOf(observations, 'difference'),
    expected,
  ) ?? pass,
})
