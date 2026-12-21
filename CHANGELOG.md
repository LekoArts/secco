# secco

## 4.2.0

### Minor Changes

- `--json` now works in watch mode. Without `--scan-once`, secco prints one JSON event per line on stdout (`ready`, `copied`, `warning`, `error`, and a final `exit`) and keeps all logs on stderr, so scripts and coding agents can follow a long-running watch. ([#328](https://github.com/LekoArts/secco/pull/328))

- Add `secco restore`. After secco installed a package through its local registry, run it in the destination to put back the original dependency versions, lockfile and Yarn settings (your other `package.json` edits stay) and reinstall the published packages. ([#327](https://github.com/LekoArts/secco/pull/327))

### Patch Changes

- Update dependencies, including Verdaccio 7.2, chokidar 6.0.1, valibot 1.6 and yargs 18.2.1 ([#324](https://github.com/LekoArts/secco/pull/324))

- secco now keeps watching when publishing to or installing from the local Verdaccio registry fails at startup. It logs the error, reports it as an `error` event under `--json`, and still copies later changes. Restart secco to install again. `--scan-once` exits with code 1 for these failures, including when the local registry doesn't start. Previously that case exited with code 0. ([#329](https://github.com/LekoArts/secco/pull/329))
  
  The `--force-verdaccio` help text no longer says that it turns off watching.
- Stop with a clear error when a destination uses Deno and secco needs to install through the local registry, instead of running unsupported Deno commands. Deno isn't supported. ([#326](https://github.com/LekoArts/secco/pull/326))

## 4.1.1

### Patch Changes

- Watch mode no longer copies a `package.json` whose dependencies were added or changed, so the next `secco` run detects the change and installs the new dependencies. secco now tells you to restart it when that happens. ([#322](https://github.com/LekoArts/secco/pull/322))

## 4.1.0

### Minor Changes

- Make secco safer to drive from scripts and AI coding agents: ([#316](https://github.com/LekoArts/secco/pull/316))
  
  - Unknown or mistyped flags now exit with code 1 and suggest the closest flag (e.g. `--scan-onc` → `Did you mean --scan-once?`). Previously they were ignored, so a typo could silently start the never-ending watch mode.
  - New `--json` flag for `--scan-once` runs: secco prints one JSON result to stdout (`{"ok":true,"mode":"copy","packages":[...],"copiedFiles":12}`, or `{"ok":false,"error":{...}}` on failure) and sends all logs to stderr.
  - When watch mode starts without a terminal, secco prints a hint to stderr on how to stop it, or to use `--scan-once` instead.
  
  A new [Coding agents](https://secco.lekoarts.de/guide/coding-agents/) guide explains how to set up your agent, including the secco agent skill (`npx skills add LekoArts/secco`).

### Patch Changes

- Polish the `--json` output of `--scan-once` runs: ([#317](https://github.com/LekoArts/secco/pull/317))
  
  - Warnings from the local Verdaccio registry now show up on stderr instead of being dropped.
  - If publishing, installing, or clearing stale files fails during the initial scan, secco logs the error, cleans up, and exits with code 1. The JSON result now carries the real error message instead of only `secco exited with code 1`.
  - Flag errors are reported as JSON for every spelling of the flag that yargs accepts (`--json=true`), and not for `--no-json` or a `--json` after `--`.
- Make secco considerably faster: ([#314](https://github.com/LekoArts/secco/pull/314))
  
  - Packages that need to be published to the local Verdaccio registry are now published in parallel. Publishing 40 packages of a monorepo went from ~24s to ~6s.
  - Verdaccio keeps the packages it downloaded from npm between runs, so installs from the local registry no longer re-download every dependency. A run with `--force-verdaccio` in an app with ~200 dependencies went from ~10.5s to ~5s.
  - Commands that don't need the local registry (e.g. `secco --version`) start ~3x faster, because Verdaccio is only loaded when it is needed.
  - Copying files into `node_modules` is about twice as fast for large monorepos.
  - Packages nested inside another package's directory now receive their own files, instead of the files being copied into the outer package.
  - With Bun, running secco again shortly after a previous run no longer fails with "No version matching … found".

## 4.0.2

### Patch Changes

- Show the underlying validation errors when a `.seccorc` file is invalid, instead of printing an empty error list for unknown keys or non-object documents. ([`9a1ddbe`](https://github.com/LekoArts/secco/commit/9a1ddbe8874128d86d3f07a35222f98146915658))

- Resolve `workspace:` and `catalog:` specifiers and pin published siblings in `peerDependencies` and `optionalDependencies`, not only `dependencies`, so packages published from a monorepo install in the destination project. ([`4fa124d`](https://github.com/LekoArts/secco/commit/4fa124d8cec54a6246bd53173591182b645c56b5))

- Remove nested packages that can't be read from the list of watched packages, so secco no longer keeps trying to copy or publish packages that don't exist. ([`2ad11a1`](https://github.com/LekoArts/secco/commit/2ad11a1225106456ed1a1a0c51f0db484c90391d))

## 4.0.1

### Patch Changes

- Improve the CLI for scripts, CI, and AI agents: ([#307](https://github.com/LekoArts/secco/pull/307))
  
  - `secco init` without a terminal (CI, scripts, agents) now fails with the exact `secco init --source <ABSOLUTE_PATH> --yes` command to run. Previously it showed a prompt nobody could answer and exited successfully without creating `.seccorc`.
  - A mistyped command like `secco instal` now fails with an error instead of silently running the default `secco` command.
  - `--help` now shows `secco` instead of `cli.mjs`, lists the supported environment variables, links to the docs, and accepts `-h`. `-v` prints the version.

## 4.0.0

### Major Changes

- Drop support for Node.js 22. secco now requires Node.js 24 or later, as its internal Verdaccio dependency was updated to v7 which doesn't support older versions. ([#306](https://github.com/LekoArts/secco/pull/306))
  
  Internal dependency updates: `verdaccio` to v7, `chokidar` to v6, and `del` to v9. Because Verdaccio 7 no longer accepts placeholder auth tokens, secco now creates a temporary user on its local registry and publishes with the token Verdaccio issues for it. No changes to your workflow are required.
  
  If your source or package already has an `.npmrc`, secco now temporarily appends its token to that file and restores the original afterwards. Previously it used `npm config set`, which wrote to your global `~/.npmrc`.

### Patch Changes

- Update internal dependencies, including Execa to v10 and Nano ID to v6. Report an explicit error when adding or installing dependencies with an unsupported package manager instead of attempting an invalid command. ([#295](https://github.com/LekoArts/secco/pull/295))

- Update internal `chokidar` dependency to v5 ([#273](https://github.com/LekoArts/secco/pull/273))

- Better tracking of empty workspaces ([#273](https://github.com/LekoArts/secco/pull/273))

## 3.1.2

### Patch Changes

- Update dependencies ([#204](https://github.com/LekoArts/secco/pull/204))

- Improve internal usage of dependencies ([#216](https://github.com/LekoArts/secco/pull/216))

## 3.1.1

### Patch Changes

- Publish package with "Trusted publishing" ([#202](https://github.com/LekoArts/secco/pull/202))

## 3.1.0

### Minor Changes

- The CLI got more functionality! ([#200](https://github.com/LekoArts/secco/pull/200))

  - Add `-s` alias for `--scan-once` and `-f` for `--force-verdaccio`
  - Add `--source` and `--yes` flag for `secco init`, making it possible to run the init command in non-interactive mode

    For example, this command will create a `.seccorc` file with the given source path:

    ```bash
    secco init --source=/absolute/path --yes
    ```

    If you don't provide the `--yes` flag you'll need to confirm the prompt.

- If your source packages have a `files` array inside their `package.json` secco will now respect that when copying over files. It will only copy over the files defined in `files`. ([#198](https://github.com/LekoArts/secco/pull/198))

  Previously, if for example your source package had this structure:

  ```sh
  .
  └── package/
      ├── src
      ├── dist
      ├── unrelated-folder
      └── README.md
  ```

  Then secco would have copied over the `unrelated-folder`, too. With `files: ["dist"]` it'll only copy that.

### Patch Changes

- Various small bug fixes: ([#200](https://github.com/LekoArts/secco/pull/200))

  - When `dist/` was in the `files` array of `package.json` it didn't correctly copy over files inside the `dist` directory
  - When `--scan-once` and `--force-verdaccio` were used together a warning was thrown about an ungraceful exit. For this codepath any cleanup tasks are run before exiting now. The warning won't show.
  - The `init` command ran the whole main function while it should only run the Enquirer prompt. This is fixed now.

- Minor bug fixes here and there to improve the usability. ([#198](https://github.com/LekoArts/secco/pull/198))

  - Reuse already started Verdaccio server when trying to start a new one. Sometimes `secco` tried to start two servers and threw an error.
  - Use `--legacy-peer-deps` for `npm install`. This helps when your source packages have incorrect peer dependencies.
  - Correctly set `process.exit(0)` and `process.exit(1)` inside secco's codebase.

## 3.0.1

### Patch Changes

- [`93a6957`](https://github.com/LekoArts/secco/commit/93a69576eb92ee697f2881b88f6862fea96d78fe) Thanks [@LekoArts](https://github.com/LekoArts)! - Add optional chaining check when checking for workspace packages

## 3.0.0

### Major Changes

- [#179](https://github.com/LekoArts/secco/pull/179) [`5976456`](https://github.com/LekoArts/secco/commit/5976456f33a0f06599c3e8431a891c18529779b8) Thanks [@renovate](https://github.com/apps/renovate)! - Update [`yargs`](https://github.com/yargs/yargs) from `17.7.2` to `18.0.0`. yargs v18 now requires Node.js `^20.19.0 || ^22.12.0 || >=23` or later.

  Since `secco` supported Node.js v18 in v2, this dependency update warrants a major update to update secco's `engines` key.

  **Breaking change:** `secco` now requires Node.js `^20.19.0 || ^22.12.0 || >=23` or later. Once you update your Node.js version, you'll be able to use secco as before.

## 2.3.6

### Patch Changes

- [#169](https://github.com/LekoArts/secco/pull/169) [`549d846`](https://github.com/LekoArts/secco/commit/549d84614bd1409cce5e2cb7690d412568b53d63) Thanks [@LekoArts](https://github.com/LekoArts)! - Migrate internal build tooling from tsup to tsdown. No behavior change should occur.

## 2.3.5

### Patch Changes

- [#160](https://github.com/LekoArts/secco/pull/160) [`ba8d673`](https://github.com/LekoArts/secco/commit/ba8d6731fb899a74a3756b22e326c292d09a50c3) Thanks [@renovate](https://github.com/apps/renovate)! - Update internal dependency `valibot` to `v1.1.0`.

## 2.3.4

### Patch Changes

- [#144](https://github.com/LekoArts/secco/pull/144) [`37da371`](https://github.com/LekoArts/secco/commit/37da371e350c6c1ec6f0f263d20c0f442218b668) Thanks [@LekoArts](https://github.com/LekoArts)! - Update internal dependencies

- [#119](https://github.com/LekoArts/secco/pull/119) [`6d6f38b`](https://github.com/LekoArts/secco/commit/6d6f38bd4c55023fc5fb26043045adb2d9fabb6d) Thanks [@renovate](https://github.com/apps/renovate)! - Update `chokidar` to v4. No change in behavior of `secco` should occur.

## 2.3.3

### Patch Changes

- [#137](https://github.com/LekoArts/secco/pull/137) [`ccf3463`](https://github.com/LekoArts/secco/commit/ccf3463f67e5f088b39391b401ddac0f7ebffa97) Thanks [@LekoArts](https://github.com/LekoArts)! - Update internal dependencies

## 2.3.2

### Patch Changes

- [`59586a8`](https://github.com/LekoArts/secco/commit/59586a8f0ac2103ab36c366f7f16e181136a61b9) Thanks [@LekoArts](https://github.com/LekoArts)! - Change pnpm workspaces detection to include all workspace: protocols, not only workspace:\*

## 2.3.1

### Patch Changes

- [#126](https://github.com/LekoArts/secco/pull/126) [`c2a3445`](https://github.com/LekoArts/secco/commit/c2a34454c93a38c01f3de504282f98a76c41eb62) Thanks [@LekoArts](https://github.com/LekoArts)! - Do not try to publish twice if workspace/catalog protocol (pnpm) is used in source with --force-verdaccio

## 2.3.0

### Minor Changes

- [#124](https://github.com/LekoArts/secco/pull/124) [`39f7eca`](https://github.com/LekoArts/secco/commit/39f7ecae275ee4fc74305f105b4918d2628f9668) Thanks [@LekoArts](https://github.com/LekoArts)! - Add support for pnpm's [`workspace:` protocol](https://pnpm.io/workspaces) and [`catalog:`](https://pnpm.io/catalogs) features inside the source directory.

  For example, if the package you want to test out has some of its dependencies defined like this:

  ```json
  {
    "name": "source",
    "dependencies": {
      "internal-dep": "workspace:*",
      "react": "catalog:react"
    }
  }
  ```

  The `workspace:*` will be transformed to `latest` before publishing (if the dependency isn't being published with secco) and the `catalog:` entries are resolved using the `pnpm-workspace.yaml` file.

## 2.2.0

### Minor Changes

- [#99](https://github.com/LekoArts/secco/pull/99) [`1593131`](https://github.com/LekoArts/secco/commit/159313193103ba27f8c5fed5915e0a88552e617e) Thanks [@LekoArts](https://github.com/LekoArts)! - Support Yarn Berry (currently v3 & v4) by modyfing the `.yarnrc.yml` file inside the destination before trying to install packages from the local Verdaccio registry

- [#101](https://github.com/LekoArts/secco/pull/101) [`d4d8ef9`](https://github.com/LekoArts/secco/commit/d4d8ef98085e74d0869af0a17b43f13989b0848e) Thanks [@LekoArts](https://github.com/LekoArts)! - Add `SECCO_VERDACCIO_PORT` environment variable. You can use this to change the default port (`4873`) when secco uses Verdaccio.

- [#101](https://github.com/LekoArts/secco/pull/101) [`d4d8ef9`](https://github.com/LekoArts/secco/commit/d4d8ef98085e74d0869af0a17b43f13989b0848e) Thanks [@LekoArts](https://github.com/LekoArts)! - You can now use secco inside destinations that are set up with [workspaces](https://docs.npmjs.com/cli/v10/using-npm/workspaces). It should work for all supported package managers (npm, yarn, pnpm, bun).

  Please note: secco will automatically use the `--force-verdaccio` flag when inside a workspaces project.

### Patch Changes

- [#101](https://github.com/LekoArts/secco/pull/101) [`d4d8ef9`](https://github.com/LekoArts/secco/commit/d4d8ef98085e74d0869af0a17b43f13989b0848e) Thanks [@LekoArts](https://github.com/LekoArts)! - Correctly display additional information e.g. during `npm install` when `VERBOSE` env var is set

## 2.1.0

### Minor Changes

- [#96](https://github.com/LekoArts/secco/pull/96) [`69c2d17`](https://github.com/LekoArts/secco/commit/69c2d17613f00ae7ca02affc12854a05969d4d86) Thanks [@LekoArts](https://github.com/LekoArts)! - Add full support for [Bun](https://bun.sh/) by correctly setting the npm registry during `bun add`. This is achieved by using the `BUN_CONFIG_REGISTRY` environment variable.

## 2.0.0

### Major Changes

- [#87](https://github.com/LekoArts/secco/pull/87) [`2de166e`](https://github.com/LekoArts/secco/commit/2de166e16ac9e350d39943ff8f76518eae40b63b) Thanks [@renovate](https://github.com/apps/renovate)! - Update [`execa`](https://github.com/sindresorhus/execa) from 8.0.1 to 9.3.0. The new v9 major version now requires at least Node.js `^18.19.0 || >=20.5.0`.

  Since `secco` supported Node.js >=18.0.0 in v1, this dependency update warrants a major update to also update secco's `engines` key.

  **Breaking change:** secco now requires Node.js `^18.19.0 || >=20.5.0` or later. This also means that the unstable Node.js 19 is no longer supported.

### Patch Changes

- [#94](https://github.com/LekoArts/secco/pull/94) [`2eb523b`](https://github.com/LekoArts/secco/commit/2eb523ba563bc012781a3eb28ebb1f765a74a1f3) Thanks [@LekoArts](https://github.com/LekoArts)! - Improve error message when no packages are found for watching

## 1.1.4

### Patch Changes

- [#80](https://github.com/LekoArts/secco/pull/80) [`be3104a`](https://github.com/LekoArts/secco/commit/be3104af3cf343b4779881952be84aa503b18de0) Thanks [@renovate](https://github.com/apps/renovate)! - Update internal dependencies, most notably valibot from 0.30.0 to 0.32.0

## 1.1.3

### Patch Changes

- [#58](https://github.com/LekoArts/secco/pull/58) [`94eb6be`](https://github.com/LekoArts/secco/commit/94eb6be8f120e576ebe0b3d617c841a95c276274) Thanks [@renovate](https://github.com/apps/renovate)! - Update dependencies

- [`b92cdbd`](https://github.com/LekoArts/secco/commit/b92cdbdd2de0b332b72ff866a01920f22a92e411) Thanks [@LekoArts](https://github.com/LekoArts)! - Improve config parsing error messages and write unit tests for Valibot logic

## 1.1.2

### Patch Changes

- [`62fa0c6`](https://github.com/LekoArts/secco/commit/62fa0c64bb696ba277e8ab8d74775e86ce2791f2) Thanks [@LekoArts](https://github.com/LekoArts)! - When secco publishes a package to the local Verdaccio registry it's in the format `<pkg-name>@1.0.0-secco-1702997119379` where `1702997119379` is the `Date.now()` timestamp. The postfix got extended by using [`nanoid`](https://github.com/ai/nanoid) to add 4 characters at the end, e.g. `<pkg-name>@1.0.0-secco-1702998721042-9hax`.

  The goal of this is to mitigate collisions during publishing when at the same timestamp publishing happens to the instance.

- [`3a7b8e5`](https://github.com/LekoArts/secco/commit/3a7b8e502cabcf163b71428d2e18d2be763f1860) Thanks [@LekoArts](https://github.com/LekoArts)! - Adjust the default list of ignored files and directories to include lock files of popular package managers. Also a bug was fixed to now correctly exclude `src` when copying over changes from source to destination. Your logs (e.g. `Copied X to Y`) now **not** include any files inside `src`.

  Also a small bug was fixed that occurred when using the `--force-verdaccio` flag. Previously, the process ended even without the `--scan-once` flag.

## 1.1.1

### Patch Changes

- [#34](https://github.com/LekoArts/secco/pull/34) [`08ad44e`](https://github.com/LekoArts/secco/commit/08ad44ef05783c0edcd5fb7da4c9b5bf05d24033) Thanks [@LekoArts](https://github.com/LekoArts)! - After updating `valibot` to the latest version, the validation for environment variables wasn't behaving correctly. The custom validation is fixed now.

## 1.1.0

### Minor Changes

- [`f482749`](https://github.com/LekoArts/secco/commit/f4827499b030b3450cb3ef00f638321cb5e7972b) Thanks [@LekoArts](https://github.com/LekoArts)! - Support `VERBOSE` environment variable to enable verbose logging. You can use this as an alternative to `--verbose` flag.

- [`ba49078`](https://github.com/LekoArts/secco/commit/ba490783a18b3160185725c0084800ab328e0b08) Thanks [@LekoArts](https://github.com/LekoArts)! - Skip packages that have `"private": true` set in their `package.json`. npm and by extension Verdaccio will refuse to publish it. If your package is a `devDependency` then this will be fine but if it's a `dependency` you'll need to remove `private`. [Learn more in npm's docs](https://docs.npmjs.com/cli/v10/configuring-npm/package-json#private).

### Patch Changes

- [`f0a80f8`](https://github.com/LekoArts/secco/commit/f0a80f89af7c7f1bb710f3b283716823df55e1ab) Thanks [@LekoArts](https://github.com/LekoArts)! - Improve some logs to make them more accurate and helpful

- [`b591967`](https://github.com/LekoArts/secco/commit/b5919678e8af4b8b02bfe253d5bddf79062889a6) Thanks [@LekoArts](https://github.com/LekoArts)! - Update `valibot` to latest version and handle deprecations

## 1.0.3

### Patch Changes

- [#12](https://github.com/LekoArts/secco/pull/12) [`a4153eb`](https://github.com/LekoArts/secco/commit/a4153ebde78659e67291c1f78491a1de932f0a21) Thanks [@LekoArts](https://github.com/LekoArts)! - Use correct `fs-extra/esm` subpath were needed to mitigate `fs.readJsonSync is not a function`

- [`516b96a`](https://github.com/LekoArts/secco/commit/516b96a35cec793aa25635347cabb1831b1e9438) Thanks [@LekoArts](https://github.com/LekoArts)! - Use correct `save-exact` flag for pnpm

## 1.0.2

### Patch Changes

- [`78528e5`](https://github.com/LekoArts/secco/commit/78528e581eaa47ecc5d7ed35a6de9af3c7c2cadc) Thanks [@LekoArts](https://github.com/LekoArts)! - Revert previous change in 1.0.1 as fs-extra has no full ESM support

## 1.0.1

### Patch Changes

- [#8](https://github.com/LekoArts/secco/pull/8) [`79bf441`](https://github.com/LekoArts/secco/commit/79bf441ff1cce1683cb910fa4c5c7df7dfc77aaf) Thanks [@LekoArts](https://github.com/LekoArts)! - Refactor the internal usage of `fs-extra` to use named imports, not the default import. Things should continue to work as usual.

## 1.0.0

### Major Changes

- [`c417042`](https://github.com/LekoArts/secco/commit/c4170422e4a88853bc3273e27e5279ca4c188681) Thanks [@LekoArts](https://github.com/LekoArts)!

  Hello 👋🏻

  Welcome to secco's first release. After testing it for a while locally I'm now releasing it as a stable `1.0.0` version. This makes it easier to follow semver best practices anyways.

  Have fun using it!
