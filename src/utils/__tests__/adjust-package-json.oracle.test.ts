import type { Observation, Verdict } from '@tanstack/oracles'
import type { PackageManager } from 'nypm'
import type { Source } from '../../types'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'

/**
 * One oracle file for `adjustPackageJson` (`src/utils/adjust-package-json.ts`),
 * the function that rewrites a source package's package.json just before secco
 * publishes it and restores it afterwards. Each `oracleProperty` below carries
 * one approved law from the exploring session on 2026-12-04.
 *
 * Approved scope decisions from that session:
 * - `workspace:` and `catalog:` rewriting stays pnpm-only. Yarn/Bun workspace
 *   sources keep their specifiers verbatim (Reading B).
 * - `devDependencies` are not rewritten; consumers never install them
 *   (Reading B), so they are covered by the "nothing else changes" law.
 * - A `catalog:` entry the workspace does not define stays literal.
 *
 * Laws 2-4 are expected to fail on the current production code: `peerDependencies`
 * and `optionalDependencies` are never pinned or protocol-resolved.
 */
import { adjustPackageJson, readPackageVersions } from '../adjust-package-json'
import { logger } from '../logger'

const CLI_NAME = 'secco'
const PUBLISHED_SIBLING = 'pkg-b'
const PUBLISHED_SIBLING_VERSION = '2.0.0'

type PackageManagerName = 'pnpm' | 'yarn' | 'bun' | 'npm'
type InstallField = 'dependencies' | 'peerDependencies' | 'optionalDependencies'
type Field = InstallField | 'devDependencies'
type EntryKind
  = | 'plain'
    | 'plain-cataloged'
    | 'sibling'
    | 'sibling-versionless'
    | 'sibling-unmapped'
    | 'sibling-null-manifest'
    | 'workspace'
    | 'catalog-default'
    | 'catalog-default-missing'
    | 'catalog-default-absent'
    | 'catalog-named'
    | 'catalog-missing'
    | 'plain-shadowed-catalog'

interface Entry {
  kind: EntryKind
  name: string
  specifier: string
}

interface History {
  pm: PackageManagerName
  /** Simulates a source where package-manager detection found nothing. */
  pmUndetected?: boolean
  hasWorkspaces: boolean
  field: Field
  version: string
  postfix: string
  entry: Entry
  noise: boolean
}

interface Expected {
  version: string
  manifest: Record<string, unknown>
  sourceString: string
  restored: string
}

const PMS: ReadonlyArray<PackageManagerName> = ['pnpm', 'yarn', 'bun', 'npm']
const INSTALL_FIELDS: ReadonlyArray<InstallField> = ['dependencies', 'peerDependencies', 'optionalDependencies']

const entries = {
  'plain': { kind: 'plain', name: 'left-pad', specifier: '^1.0.0' },
  'plain-cataloged': { kind: 'plain-cataloged', name: 'left-pad', specifier: '^1.0.0' },
  'sibling': { kind: 'sibling', name: PUBLISHED_SIBLING, specifier: '^2.0.0' },
  'sibling-versionless': { kind: 'sibling-versionless', name: PUBLISHED_SIBLING, specifier: '^2.0.0' },
  'sibling-unmapped': { kind: 'sibling-unmapped', name: PUBLISHED_SIBLING, specifier: '^2.0.0' },
  'sibling-null-manifest': { kind: 'sibling-null-manifest', name: PUBLISHED_SIBLING, specifier: '^2.0.0' },
  'catalog-default': { kind: 'catalog-default', name: 'cat-dep', specifier: 'catalog:' },
  'catalog-default-explicit': { kind: 'catalog-default', name: 'cat-dep', specifier: 'catalog:default' },
  'catalog-default-missing': { kind: 'catalog-default-missing', name: 'cat-dep', specifier: 'catalog:' },
  'catalog-default-absent': { kind: 'catalog-default-absent', name: 'cat-dep', specifier: 'catalog:' },
  'catalog-named': { kind: 'catalog-named', name: 'named-dep', specifier: 'catalog:react' },
  'catalog-missing': { kind: 'catalog-missing', name: 'missing-dep', specifier: 'catalog:react' },
  'plain-shadowed-catalog': { kind: 'plain-shadowed-catalog', name: 'plain-dep', specifier: '1.0.0' },
} satisfies Record<string, Entry>

const workspaceEntries: ReadonlyArray<Entry> = [
  { kind: 'workspace', name: 'ws-dep', specifier: 'workspace:*' },
  { kind: 'workspace', name: 'ws-dep', specifier: 'workspace:^' },
  { kind: 'workspace', name: 'ws-dep', specifier: 'workspace:^1.2.3' },
]

function history(partial: Partial<History> & Pick<History, 'pm' | 'field' | 'entry'>): History {
  return {
    hasWorkspaces: true,
    version: '1.2.3',
    postfix: 'abc123',
    noise: false,
    ...partial,
  }
}

function every(pms: ReadonlyArray<PackageManagerName>, fields: ReadonlyArray<Field>, entryVariants: ReadonlyArray<Entry>, others: Partial<History> = {}) {
  const result: Array<History> = []
  for (const pm of pms) {
    for (const field of fields) {
      for (const entry of entryVariants)
        result.push(history({ pm, field, entry, ...others }))
    }
  }
  return result
}

/* A small workspace manifest the driver writes beside the package. */
function workspaceManifest(history: History) {
  const lines = ['packages:', '  - packages/*']
  if (history.entry.kind === 'catalog-default' || history.entry.kind === 'plain-cataloged') {
    lines.push('catalog:', `  ${history.entry.name}: ${history.entry.kind === 'plain-cataloged'
      ? '9.9.9'
      : '1.5.0'}`)
  }
  if (history.entry.kind === 'catalog-default-missing')
    lines.push('catalog:', '  other-dep: 1.0.0')
  if (history.entry.kind === 'catalog-named') {
    lines.push('catalogs:', '  react:', `    ${history.entry.name}: 2.5.0`)
  }
  if (history.entry.kind === 'plain-shadowed-catalog') {
    // A catalog literally named `undefined` distinguishes the catalog-prefix
    // guard: `'1.0.0'.split(':')[1]` is `undefined`, so only a checked prefix
    // keeps this plain specifier literal.
    lines.push('catalogs:', '  undefined:', `    ${history.entry.name}: 7.7.7`)
  }
  return `${lines.join('\n')}\n`
}

function noiseFields(history: History) {
  const noise: Record<string, unknown> = {
    description: 'oracle fixture',
    scripts: { build: 'echo build' },
  }
  if (history.field !== 'devDependencies')
    noise.devDependencies = { 'dev-workspace-dep': 'workspace:*' }

  return noise
}

/** The package.json the source package has before secco touches it. */
function sourceManifest(history: History) {
  return {
    name: 'pkg-a',
    version: history.version,
    [history.field]: { [history.entry.name]: history.entry.specifier },
    ...noiseFields(history),
  }
}

/** What the approved laws say the published package.json holds. */
function expectedEntryValue(history: History) {
  const { entry } = history
  if (entry.kind === 'sibling' && history.field !== 'devDependencies')
    return `${PUBLISHED_SIBLING_VERSION}-${CLI_NAME}-${history.postfix}`

  const pnpmWorkspace = history.pm === 'pnpm' && !history.pmUndetected && history.hasWorkspaces
  if (!pnpmWorkspace || history.field === 'devDependencies')
    return entry.specifier

  if (entry.kind === 'workspace')
    return 'latest'

  if (entry.kind === 'catalog-default')
    return '1.5.0'

  if (entry.kind === 'catalog-named')
    return '2.5.0'

  return entry.specifier
}

/** The pnpm workspace features the approved laws say the call adjusts. */
function expectedFeatures(history: History) {
  if (history.pm !== 'pnpm' || history.pmUndetected || !history.hasWorkspaces || history.field === 'devDependencies')
    return []

  if (history.entry.kind === 'workspace')
    return ['workspace:']
  if (history.entry.kind === 'catalog-default')
    return ['catalog:default']
  if (history.entry.kind === 'catalog-named')
    return ['catalog:<name>']
  return []
}

const DEBUG_PREFIX = `Adjusted pnpm workspaces features for pkg-a: `

function expectedDebugMessage(history: History) {
  const features = expectedFeatures(history)
  return features.length > 0
    ? `${DEBUG_PREFIX}${features.join(', ')}`
    : undefined
}

function expectedOf(history: History): Expected {
  const source = sourceManifest(history)
  const version = `${history.version}-${CLI_NAME}-${history.postfix}`
  const manifest: Record<string, unknown> = { ...source }
  manifest.version = version
  const fieldEntries = { ...(source[history.field] as Record<string, string>) }
  fieldEntries[history.entry.name] = expectedEntryValue(history)
  manifest[history.field] = fieldEntries
  const sourceString = JSON.stringify(source)

  return {
    version,
    manifest,
    sourceString,
    restored: sourceString,
  }
}

function labelOf(history: History) {
  return `${history.pm}${history.pmUndetected ? ' (pm undetected)' : ''}${history.hasWorkspaces ? '+workspaces' : ''} ${history.field} ${history.entry.kind} ${history.entry.specifier} (${history.version}, ${history.postfix})`
}

function observationOf(observations: ReadonlyArray<Observation>, checkpoint: string) {
  for (let i = observations.length - 1; i >= 0; i -= 1) {
    if (observations[i].checkpoint === checkpoint)
      return observations[i].value
  }
  return undefined
}

function thrownOf(observations: ReadonlyArray<Observation>) {
  return observationOf(observations, 'threw')
}

async function drive(history: History, observe: (checkpoint: string, value: unknown) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'secco-oracle-'))
  const packageJsonPath = join(dir, 'package.json')
  const siblingDir = join(dir, 'packages', PUBLISHED_SIBLING)
  const debugSpy = vi.spyOn(logger, 'debug')
  const ignoreCalls: Array<{ packageName: string, contents: Array<string> }> = []
  let ignoreReverts = 0

  try {
    await mkdir(siblingDir, { recursive: true })
    const sourceString = JSON.stringify(sourceManifest(history))
    await writeFile(packageJsonPath, sourceString)
    await writeFile(join(siblingDir, 'package.json'), history.entry.kind === 'sibling-null-manifest'
      ? 'null'
      : JSON.stringify(history.entry.kind === 'sibling-versionless'
          ? { name: PUBLISHED_SIBLING }
          : { name: PUBLISHED_SIBLING, version: PUBLISHED_SIBLING_VERSION }))
    if (history.hasWorkspaces)
      await writeFile(join(dir, 'pnpm-workspace.yaml'), workspaceManifest(history))

    const packageNamesToFilePath = new Map<string, string>(history.entry.kind === 'sibling-unmapped'
      ? []
      : [
          [PUBLISHED_SIBLING, siblingDir],
        ])
    const source: Source = {
      path: dir,
      hasWorkspaces: history.hasWorkspaces,
      packages: [],
      packageNamesToFilePath,
      pm: history.pmUndetected
        ? undefined
        : { name: history.pm, command: history.pm } as PackageManager,
    }

    observe('source', sourceString)

    let revert: (() => void) | undefined
    try {
      const packagesToPublish = history.entry.kind.startsWith('sibling')
        ? [PUBLISHED_SIBLING]
        : []
      // Production reads every version up front (publishPackagesAndInstall), then adjusts each package
      const result = adjustPackageJson({
        sourcePkgJsonPath: packageJsonPath,
        packageName: 'pkg-a',
        packageNamesToFilePath,
        packagesToPublish,
        packageVersions: readPackageVersions(packagesToPublish, packageNamesToFilePath),
        ignorePackageJsonChanges: (packageName, contents) => {
          ignoreCalls.push({
            packageName,
            contents: [...contents],
          })
          return () => {
            ignoreReverts += 1
          }
        },
        versionPostfix: history.postfix,
        source,
      })
      revert = result.revertAdjustPackageJson

      observe('written', JSON.parse(await readFile(packageJsonPath, 'utf8')))
      observe('version', result.newPackageVersion)
      observe('debug', debugSpy.mock.calls
        .map(call => String(call[0]))
        .filter(message => message.startsWith(DEBUG_PREFIX)))
      observe('ignoreCalls', ignoreCalls)
    }
    catch (error) {
      observe('threw', error instanceof Error
        ? error.message
        : String(error))
    }
    finally {
      try {
        revert?.()
      }
      catch (error) {
        observe('revertThrew', error instanceof Error
          ? error.message
          : String(error))
      }
      observe('ignoreReverts', ignoreReverts)
    }

    observe('restored', await readFile(packageJsonPath, 'utf8'))
  }
  finally {
    debugSpy.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
}

function guardedCheck(law: string, check: (history: History, observations: ReadonlyArray<Observation>, expected: Expected) => Verdict) {
  return (history: History, observations: ReadonlyArray<Observation>, expected: Expected) => {
    const threw = thrownOf(observations)
    if (threw !== undefined)
      return violation('call', `${law} was not reached: production threw ${String(threw)}`)
    return check(history, observations, expected)
  }
}

function fieldValue(law: string, history: History, observations: ReadonlyArray<Observation>, expected: Expected) {
  const written = observationOf(observations, 'written') as Record<string, Record<string, string>> | undefined
  return differs(
    `written.${history.field}`,
    law,
    written?.[history.field],
    expected.manifest[history.field],
  )
}

/* ------------------------------------------------------------------------- */
/* Law 1: version.                                                            */
/* ------------------------------------------------------------------------- */

const lawVersion = 'the published version is `<version>-secco-<postfix>`'

oracleProperty<History, Expected>({
  id: 'adjust-package-json.version',
  law: {
    statement: 'For every package.json with a string version and every postfix, the written version is `<version>-secco-<postfix>`, and the call returns that same version.',
    authority: 'src/utils/adjust-package-json.ts:13 and the existing test `should change version`',
    limits: 'Only the `version` field and the returned `newPackageVersion`; other fields are the subject of the other laws.',
  },
  owns: ['src/utils/adjust-package-json.ts#adjustPackageJson'],
  histories: [
    ...['1.2.3', '0.0.0'].flatMap(version => ['abc123', '7f3a9c'].map(postfix => history({
      pm: 'pnpm',
      field: 'dependencies',
      entry: entries.plain,
      version,
      postfix,
    }))),
    ...PMS.map(pm => history({
      pm,
      field: 'dependencies',
      entry: entries.plain,
      version: '2.0.0',
      postfix: 'seed',
    })),
  ],
  label: labelOf,
  model: history => expectedOf(history),
  driver: drive,
  check: guardedCheck(lawVersion, (history, observations, expected) => {
    const written = observationOf(observations, 'written') as Record<string, unknown> | undefined
    return differs('written.version', lawVersion, written?.version, expected.version)
      ?? differs('version', lawVersion, observationOf(observations, 'version'), expected.version)
      ?? pass
  }),
})

/* ------------------------------------------------------------------------- */
/* Law 2: published siblings are pinned in every install-relevant field.      */
/* ------------------------------------------------------------------------- */

const lawSibling = 'a package being published is pinned in dependencies, peerDependencies and optionalDependencies'

oracleProperty<History, Expected>({
  id: 'adjust-package-json.published-sibling-pinned',
  law: {
    statement: 'For every install-relevant field (dependencies, peerDependencies, optionalDependencies) and every package in packagesToPublish declared there, the written value is that package\'s on-disk version plus `-secco-<postfix>`. A declared package with no on-disk version, or one missing from packageNamesToFilePath, is left unchanged.',
    authority: 'src/utils/adjust-package-json.ts:14 ("to make sure they are installed"), approved law 2 on 2026-12-04',
    limits: 'With Reading B, `devDependencies` are not pinned. The sibling version comes from the sibling package.json on disk, read by `readPackageVersions` before any package.json is rewritten. That the snapshot is taken before concurrent rewrites is checked by the publish-batch oracle.',
  },
  owns: ['src/utils/adjust-package-json.ts#adjustPackageJson', 'src/utils/adjust-package-json.ts#readPackageVersions'],
  histories: [
    ...every(PMS, INSTALL_FIELDS, [entries.sibling], { hasWorkspaces: false }),
    ...every(PMS, INSTALL_FIELDS, [entries.sibling], { hasWorkspaces: true }),
    ...every(PMS, INSTALL_FIELDS, [entries['sibling-versionless'], entries['sibling-unmapped']], { hasWorkspaces: false }),
  ],
  label: labelOf,
  model: history => expectedOf(history),
  driver: drive,
  check: guardedCheck(lawSibling, (history, observations, expected) => fieldValue(lawSibling, history, observations, expected) ?? pass),
})

/* ------------------------------------------------------------------------- */
/* Law 3: `workspace:` is resolved for pnpm workspaces.                       */
/* ------------------------------------------------------------------------- */

const lawWorkspace = 'every install-relevant `workspace:` specifier of a pnpm workspace source becomes `latest`'

oracleProperty<History, Expected>({
  id: 'adjust-package-json.workspace-protocol',
  law: {
    statement: 'For a pnpm source with workspaces, every `workspace:` specifier in dependencies, peerDependencies or optionalDependencies is written as `latest`. Other package managers and `devDependencies` keep the specifier verbatim (Reading B).',
    authority: 'src/utils/adjust-package-json.ts:15 and approved laws 3 and 6 on 2026-12-04',
    limits: 'The `workspace:` forms are sampled from `*`, `^` and `^1.2.3`; pnpm-only resolution is the approved reading.',
  },
  owns: ['src/utils/adjust-package-json.ts#adjustPackageJson'],
  histories: [
    ...every(PMS, INSTALL_FIELDS, workspaceEntries),
    ...every(['pnpm'], INSTALL_FIELDS, workspaceEntries, { hasWorkspaces: false }),
    ...every(['pnpm'], INSTALL_FIELDS, workspaceEntries, { pmUndetected: true }),
  ],
  label: labelOf,
  model: history => expectedOf(history),
  driver: drive,
  check: guardedCheck(lawWorkspace, (history, observations, expected) => fieldValue(lawWorkspace, history, observations, expected) ?? pass),
})

/* ------------------------------------------------------------------------- */
/* Law 4: `catalog:` is resolved for pnpm workspaces.                         */
/* ------------------------------------------------------------------------- */

const lawCatalog = 'every install-relevant `catalog:` specifier of a pnpm workspace source becomes the catalog version'

oracleProperty<History, Expected>({
  id: 'adjust-package-json.catalog-protocol',
  law: {
    statement: 'For a pnpm source with workspaces, `catalog:` and `catalog:default` become the default catalog\'s version and `catalog:<name>` becomes that named catalog\'s version, in dependencies, peerDependencies and optionalDependencies. An entry the catalog does not define stays literal; other package managers keep the specifier (Reading B).',
    authority: 'src/utils/adjust-package-json.ts:16 and approved laws 4 and 6 on 2026-12-04',
    limits: 'Catalog versions are fixed fixtures (default 1.5.0, `react` 2.5.0); an entry the catalog does not define, or a workspace with no catalog, stays literal. The missing-entry reading is the approved one. A fixture with a catalog named `undefined` covers a plain specifier staying literal.',
  },
  owns: ['src/utils/adjust-package-json.ts#adjustPackageJson'],
  histories: every(PMS, INSTALL_FIELDS, [
    entries['catalog-default'],
    entries['catalog-default-explicit'],
    entries['catalog-default-missing'],
    entries['catalog-default-absent'],
    entries['catalog-named'],
    entries['catalog-missing'],
    entries['plain-cataloged'],
    entries['plain-shadowed-catalog'],
  ]),
  label: labelOf,
  model: history => expectedOf(history),
  driver: drive,
  check: guardedCheck(lawCatalog, (history, observations, expected) => fieldValue(lawCatalog, history, observations, expected) ?? pass),
})

/* ------------------------------------------------------------------------- */
/* Law 5: restoration.                                                        */
/* ------------------------------------------------------------------------- */

const lawRestore = 'reverting the adjustment restores the package.json byte for byte'

oracleProperty<History, Expected>({
  id: 'adjust-package-json.restores-on-revert',
  law: {
    statement: 'For every call, after the returned `revertAdjustPackageJson` runs, the file\'s bytes equal the bytes from before the call, and the returned `newPackageVersion` equals the version that was written.',
    authority: 'the existing test `should revert changes on cleanup` and the registered cleanup task',
    limits: 'A noisy file (description, scripts, devDependencies) is included through law 6 histories; this property checks plain and sibling entries.',
  },
  owns: ['src/utils/adjust-package-json.ts#adjustPackageJson'],
  histories: every(['pnpm', 'npm'], INSTALL_FIELDS, [entries.plain, entries.sibling]),
  label: labelOf,
  model: history => expectedOf(history),
  driver: drive,
  check: guardedCheck(lawRestore, (history, observations, expected) => {
    const written = observationOf(observations, 'written') as Record<string, unknown> | undefined
    return differs('restored', lawRestore, observationOf(observations, 'restored'), expected.restored)
      ?? differs('version', lawRestore, observationOf(observations, 'version'), written?.version)
      ?? pass
  }),
})

/* ------------------------------------------------------------------------- */
/* Law 6: nothing else changes.                                               */
/* ------------------------------------------------------------------------- */

const lawUntouched = 'no field other than version and the resolved entry changes'

oracleProperty<History, Expected>({
  id: 'adjust-package-json.untouched-fields',
  law: {
    statement: 'For every call, every package.json field other than `version` and the resolved dependency entry is unchanged; in particular `devDependencies` keep `workspace:` specifiers verbatim.',
    authority: 'src/utils/adjust-package-json.ts:12-17 (the enumerated edit list), approved law 6 on 2026-12-04 (Reading B for devDependencies)',
    limits: 'The noise fields are name, description, scripts and a `devDependencies` workspace specifier.',
  },
  owns: ['src/utils/adjust-package-json.ts#adjustPackageJson'],
  histories: [
    ...every(PMS, INSTALL_FIELDS, [entries.plain], { noise: true }),
    ...every(PMS, ['devDependencies'], [entries.plain, workspaceEntries[1]], { noise: true }),
  ],
  label: labelOf,
  model: history => expectedOf(history),
  driver: drive,
  check: guardedCheck(lawUntouched, (history, observations, expected) => {
    const written = observationOf(observations, 'written')
    return differs('written', lawUntouched, written, expected.manifest) ?? pass
  }),
})

/* ------------------------------------------------------------------------- */
/* Law 7: no throw on valid input.                                            */
/* ------------------------------------------------------------------------- */

const lawNoThrow = 'a valid package.json and workspace manifest make the call return instead of throwing'

oracleProperty<History, Expected>({
  id: 'adjust-package-json.returns-on-valid-input',
  law: {
    statement: 'For every valid package.json and workspace manifest, the call returns `{ newPackageVersion, revertAdjustPackageJson }` instead of throwing.',
    authority: 'the function\'s return shape in src/utils/adjust-package-json.ts and approved law 7 on 2026-12-04',
    limits: 'Validity is the fixtures\' shape: an object with a string version and string dependency entries.',
  },
  owns: ['src/utils/adjust-package-json.ts#adjustPackageJson'],
  histories: [
    ...every(PMS, INSTALL_FIELDS, [entries.plain, workspaceEntries[1]]),
    ...every(PMS, INSTALL_FIELDS, [entries.sibling], { hasWorkspaces: true }),
  ],
  label: labelOf,
  model: history => expectedOf(history),
  driver: drive,
  check: (history, observations) => {
    const threw = thrownOf(observations)
    if (threw !== undefined)
      return violation('call', lawNoThrow, `production threw ${String(threw)}`)
    if (typeof observationOf(observations, 'version') !== 'string')
      return violation('version', lawNoThrow, 'the call did not return a string newPackageVersion')
    return pass
  },
})

/* ------------------------------------------------------------------------- */
/* Law 8: the pnpm workspace debug log names exactly the adjusted features.   */
/* ------------------------------------------------------------------------- */

const lawDebug = 'the pnpm workspace debug log names exactly the adjusted features'

oracleProperty<History, Expected>({
  id: 'adjust-package-json.debug-log',
  law: {
    statement: 'For a pnpm source with workspaces, when at least one install-relevant `workspace:`, default catalog or named catalog specifier was resolved, `logger.debug` reports `Adjusted pnpm workspaces features for <package>: <features>` with the resolved feature names in `workspace:`, `catalog:default`, `catalog:<name>` order. When nothing was resolved, no such message is logged.',
    authority: 'src/utils/adjust-package-json.ts:52-55, 68, 91, 110 and 116-125, approved law 8 on 2026-12-04',
    limits: 'Only messages with the `Adjusted pnpm workspaces features for pkg-a: ` prefix are observed; other debug output is out of scope.',
  },
  owns: ['src/utils/adjust-package-json.ts#adjustPackageJson'],
  histories: [
    ...PMS.flatMap(pm => [
      history({ pm, field: 'dependencies', entry: workspaceEntries[0] }),
      history({ pm, field: 'dependencies', entry: workspaceEntries[1] }),
      history({ pm, field: 'peerDependencies', entry: entries['catalog-default'] }),
      history({ pm, field: 'optionalDependencies', entry: entries['catalog-named'] }),
      history({ pm, field: 'dependencies', entry: entries['catalog-missing'] }),
      history({ pm, field: 'devDependencies', entry: workspaceEntries[0] }),
    ]),
    history({ pm: 'pnpm', field: 'dependencies', entry: entries.plain }),
    history({ pm: 'pnpm', field: 'dependencies', entry: entries['plain-cataloged'] }),
    history({ pm: 'pnpm', field: 'dependencies', entry: entries['catalog-default-missing'] }),
    history({ pm: 'pnpm', field: 'dependencies', entry: entries['catalog-default-absent'] }),
    history({
      pm: 'pnpm',
      field: 'dependencies',
      entry: workspaceEntries[0],
      hasWorkspaces: false,
    }),
    history({
      pm: 'pnpm',
      field: 'dependencies',
      entry: workspaceEntries[0],
      pmUndetected: true,
    }),
  ],
  label: labelOf,
  model: history => expectedOf(history),
  driver: drive,
  check: guardedCheck(lawDebug, (history, observations) => {
    const expected = expectedDebugMessage(history)
    const logged = (observationOf(observations, 'debug') as Array<string> | undefined) ?? []
    const expectedMessages = expected === undefined
      ? []
      : [expected]
    return differs('debug', lawDebug, logged, expectedMessages) ?? pass
  }),
})

/* ------------------------------------------------------------------------- */
/* Law 9: the watcher ignore callback and its revert.                         */
/* ------------------------------------------------------------------------- */

const lawIgnore = 'the ignore callback receives the package name and both manifest strings, and its revert runs on cleanup'

oracleProperty<History, Expected>({
  id: 'adjust-package-json.ignore-callback',
  law: {
    statement: 'Every call invokes `ignorePackageJsonChanges(packageName, [originalString, adjustedString])` exactly once with the package name and the manifest bytes before and after adjustment. Running `revertAdjustPackageJson` invokes the callback\'s returned revert exactly once and does not throw.',
    authority: 'src/utils/adjust-package-json.ts:130 and 136-140 plus the `ignorePackageJsonChanges` contract in src/watcher.ts:143-149 (approved law 9 on 2026-12-04)',
    limits: 'The callback is driven through the oracle harness; its own watcher bookkeeping is not observed.',
  },
  owns: ['src/utils/adjust-package-json.ts#adjustPackageJson'],
  histories: every(['pnpm', 'npm'], INSTALL_FIELDS, [entries.plain, entries.sibling], { hasWorkspaces: true }),
  label: labelOf,
  model: history => expectedOf(history),
  driver: drive,
  check: guardedCheck(lawIgnore, (history, observations, expected) => {
    const calls = (observationOf(observations, 'ignoreCalls') as Array<{ packageName: string, contents: Array<string> }> | undefined) ?? []
    const expectedCalls = [
      {
        packageName: 'pkg-a',
        contents: [
          expected.sourceString,
          JSON.stringify(expected.manifest),
        ],
      },
    ]
    return differs('ignoreCalls', lawIgnore, calls, expectedCalls)
      ?? differs('ignoreReverts', lawIgnore, observationOf(observations, 'ignoreReverts'), 1)
      ?? differs('revertThrew', lawIgnore, observationOf(observations, 'revertThrew'), undefined)
      ?? pass
  }),
})

/* ------------------------------------------------------------------------- */
/* Law 10: a sibling manifest that is not an object is treated as versionless. */
/* ------------------------------------------------------------------------- */

const lawNullSibling = 'a sibling package.json that does not parse to an object is treated as versionless'

oracleProperty<History, Expected>({
  id: 'adjust-package-json.null-sibling-manifest',
  law: {
    statement: 'For every install-relevant field, when a published sibling\'s package.json parses to `null`, the entry keeps its specifier and the call still returns a published version instead of throwing.',
    authority: 'the optional-chain defence in src/utils/adjust-package-json.ts:38-41 and approved law 10 on 2026-12-04',
    limits: 'Only the `null` document is sampled; other malformed JSON is out of scope.',
  },
  owns: ['src/utils/adjust-package-json.ts#adjustPackageJson'],
  histories: every(PMS, INSTALL_FIELDS, [entries['sibling-null-manifest']], { hasWorkspaces: false }),
  label: labelOf,
  model: history => expectedOf(history),
  driver: drive,
  check: guardedCheck(lawNullSibling, (history, observations, expected) => {
    const written = observationOf(observations, 'written') as Record<string, unknown> | undefined
    return differs(`written.${history.field}`, lawNullSibling, (written?.[history.field] as Record<string, string> | undefined)?.[history.entry.name], history.entry.specifier)
      ?? differs('written.version', lawNullSibling, written?.version, expected.version)
      ?? pass
  }),
})
