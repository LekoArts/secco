<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/src/assets/secco-dark.svg">
    <img src="./docs/src/assets/secco.svg" width="40" height="40" align="absmiddle" alt="">
  </picture>
  secco
</h1>

**Local package testing made easy.**

secco is a command-line tool for local development. It uses [Verdaccio](https://verdaccio.org/) and direct file copying to apply your latest changes to other projects.

When developing and maintaining (multiple) packages, it's a real hassle to use something like `npm link`. But you also don't want to publish your changes to npm's remote registry. Both have a lot of pitfalls as they might break on complicated dependency chains or symlinking.

secco solves these problems and streamlines the process of local package testing.

<img src="./docs/public/demo.svg" alt="Terminal demo: secco init points my-app at a local checkout of @acme/greet, secco starts watching, and saving an edit to the library in vim is copied into my-app's node_modules, so the running app restarts and prints the new greeting" width="960">

Edit a package and the app that uses it picks up the change right away. No `npm link`, no publishing, no reinstalling.

**Want to try it?** Start with our [Getting Started](https://secco.lekoarts.de/guide/) guide. Need a longer explanation? Read our [Learn secco](https://secco.lekoarts.de/guide/learn-secco/) tutorial.

**Features:**

- **File Sync & Package Publishing.** By default, changes will be copied over from the source into the destination's `node_modules` folder. If necessary, changes are published to a local [Verdaccio](https://verdaccio.org/) registry first, so that you don't have to worry about symlinks or dependency hell.
- **Link Multiple Projects.** secco reads the `.seccorc` file to make the connection between destination and source. This allows you to use `secco` with as many source folders as you wish.
- **npm, yarn, pnpm, and bun support.** You can use any of these package managers in your source and destination projects. Deno isn't supported.
- **Watch and CI mode.** By default, secco starts a watch task. But you can also only run it once, enabling CI End-To-End testing use cases.
- **Workspaces.** Your source & destination folders can be a monorepo using workspaces.

<a href="https://www.lekoarts.de?utm_source=secco">
  <img alt="lekoarts.de" src="https://img.shields.io/badge/-website-blue">
</a>
<a href="https://bsky.app/profile/lekoarts.de">
  <img src="https://img.shields.io/badge/Bluesky-0285FF?logo=bluesky&logoColor=fff" alt="Follow @lekoarts.de" />
</a>
<a href="https://mastodon.social/@lekoarts">
  <img alt="Mastodon Follow" src="https://img.shields.io/mastodon/follow/109244982385960702">
</a>

## Installation

Using a global installation:

```shell
npm install --global secco
```

You can also use [`npx`](https://docs.npmjs.com/cli/v10/commands/npx) to invoke it.

```shell
npx secco@latest --help
```

<a href="https://www.npmjs.org/package/secco">
  <img src="https://img.shields.io/npm/v/secco.svg" alt="Current npm package version." />
</a>
<a href="https://npmcharts.com/compare/secco?minimal=true">
  <img src="https://img.shields.io/npm/dm/secco.svg" alt="Downloads per month on npm." />
</a>
<a href="https://npmcharts.com/compare/secco?minimal=true">
  <img src="https://img.shields.io/npm/dt/secco.svg" alt="Total downloads on npm." />
</a>

## Usage

It's recommended to also go through the [Getting Started](https://secco.lekoarts.de/guide/) guide to understand how you can leverage `secco` in your projects.

secco uses the terms **source** and **destination** throughout its docs and messages. The **source** refers to the root folder that contains the package(s) that you want to test in other places. The **destination** refers to the folder you want to test your package(s) in. So your destination's `package.json` should have the source as a dependency.

secco **requires** to either find a `.seccorc` file in the destination (with `source.path` set) or that the `SECCO_SOURCE_PATH` environment variable is defined.

Here's an overview of all available commands and flags:

```shell
Usage: secco <command>

Commands:
  secco                             Scan destination and copy files from source  [default]
  secco packages [packageNames...]  Specify list of packages you want to link
  secco init                        Initialize a new .seccorc file
  secco restore                     Undo the changes from installing through the local registry

Options:
  -h, --help             Show help  [boolean]
  -v, --version          Show version number  [boolean]
  -s, --scan-once        Scan source once and do not start file watching  [boolean] [default: false]
  -f, --force-verdaccio  Always install through the local Verdaccio registry at startup (watch mode still copies later changes)  [boolean] [default: false]
      --json             Print JSON to stdout and logs to stderr: one result with --scan-once, otherwise one event per line  [boolean] [default: false]
      --verbose          Output verbose logging  [boolean] [default: false]

Examples:
  secco                                     Scan destination and copy files from source
  secco --scan-once                         Copy once and exit, e.g. in CI or scripts
  secco --scan-once --json                  Copy once and print a machine-readable result, e.g. for coding agents
  secco --json                              Watch and print one JSON event per line (ready, copied, warning, error, exit)
  secco packages ars aurea                  Copy specified packages from source to destination
  secco restore                             Go back to the published packages after secco installed from its local registry
  secco init --source=/absolute/path --yes  Create a .seccorc file in the current dir with the provided source path without any prompts

Environment variables:
  SECCO_SOURCE_PATH     Absolute path to the source, used instead of .seccorc
  SECCO_VERDACCIO_PORT  Port of the local Verdaccio registry (default: 4873)
  VERBOSE               Same as --verbose

Learn more: https://secco.lekoarts.de
```

## Coding agents

Coding agents can drive secco with `secco --scan-once --json`. Install the [secco agent skill](./skills/secco/SKILL.md) to teach your agent how:

```shell
npx skills add LekoArts/secco
```

## Documentation

Visit secco's [official documentation](https://secco.lekoarts.de).

## Contributing

Want to improve secco? Great! Read the [Contributing guide](https://github.com/LekoArts/secco/blob/main/CONTRIBUTING.md) to get started.
