---
title: Commands
description: Reference page of secco's available commands
sidebar:
  order: 1
---

## `secco init`

Run this command inside your destination folder. You'll be asked questions about your source folder and at the end of the questionnaire a new `.seccorc` config file will be created.

By default, the `secco init` command is an interactive prompt. However, if you want to use it in non-interactive environments you can provide both `--source` and `--yes` flags.

```shell
secco init --source=/absolute-path/to/directory --yes
```

**Optional flags:**

- `--source`: Absolute path to the source directory
- `--yes`: Skip confirmation prompts

## `secco`

`secco` will scan your destination's `package.json` file and compare it with the available packages inside your source. It'll then copy over all changes into your destination's `node_modules` folder. Additionally, a watch task is started to continue copying over changes. Packages that have [`"private": true`](https://docs.npmjs.com/cli/v10/configuring-npm/package-json#private) set will be ignored.

Typically you'll want to also start a `watch` script inside your source to continuously compile your package artifacts.

## `secco packages`

If you don't want the default [`secco` command](#secco) to copy over all packages of your source, you can use the `secco packages` command.

It allows you to provide a list of packages for secco to watch. Separate them by spaces like so:

```shell
secco packages ars aurea
```

You need to use the exact package names, things like regexp or glob patterns are not supported.

## `secco restore`

When secco installs a package through its local registry, it changes your destination: dependencies in `package.json` point at a temporary `<version>-secco-<postfix>` version, the lockfile follows, and with Yarn Berry secco also changes `.yarnrc.yml`. Run `secco restore` inside the destination when you're done testing to undo that:

```shell
secco restore
```

It sets only those dependency versions back to what they were before secco's first install (any other edits you made to `package.json` stay), restores the lockfile and `.yarnrc.yml`, and reinstalls so `node_modules` uses the published packages again.

:::caution
The lockfile and `.yarnrc.yml` are restored as whole files: edits you made to them after secco's first install are discarded, and if one of them didn't exist before, it's deleted. The reinstall then updates the lockfile for any dependencies you changed in `package.json` in the meantime.
:::

secco remembers the original state in your cache directory (`$XDG_CACHE_HOME/secco` or `~/.cache/secco`), so run `secco restore` from the same directory you ran `secco` in. If there's nothing to restore, it says so and exits successfully.
