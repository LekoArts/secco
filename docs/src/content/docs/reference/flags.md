---
title: Global Flags
description: Reference page of secco's available global flags
sidebar:
  order: 99999
---

These are the flags that you can use throughout the CLI. If not noted otherwise, you can use them with every command.

secco rejects flags it doesn't know. A mistyped flag like `--scan-onc` exits with code 1 and suggests the closest flag (`Did you mean --scan-once?`), so a typo can't silently start the watch mode.

## `--help`

- **Alias:** `-h`

Shows the help menu of `secco`. You can also show help menus of subcommands, e.g. `secco packages --help`.

## `--version`

- **Alias:** `-v`

Displays the current version of `secco`.

## `--verbose`

Output additional debug logs and more information.

## `--scan-once`

- **Alias:** `-s`

- **Commands:** `secco`, `secco packages`

By default `secco` starts a watch script to listen for changes. If you want to disable this behavior, use `--scan-once`. This way `secco` will do an initial scan, copy the changes, and then quit.

This is useful for CI environments as you can e.g. set up automated test sites with latest code changes. See the [CI guide](/guide/continuous-integration/) for more information.

## `--force-verdaccio`

- **Alias:** `-f`

- **Commands:** `secco`, `secco packages`

Disable the copying of files into `node_modules` and always use Verdaccio. This is helpful for ensuring in e.g. End-To-End test environments that the package installation is correct.

## `--json`

- **Commands:** `secco`, `secco packages`

Print a single JSON result to stdout when the run finishes, and send all logs to stderr. Requires `--scan-once`. Using it without `--scan-once` exits with code 1.

This is meant for scripts and [coding agents](/guide/coding-agents/) that need to know whether a run worked without parsing logs:

```shell
secco --scan-once --json
```

```json
{ "ok": true, "mode": "copy", "packages": ["my-lib"], "copiedFiles": 12 }
```

When the run fails, `ok` is `false` and `error` holds the message and, if available, a hint:

```json
{ "ok": false, "error": { "message": "No `.seccorc` file found in /path/to/app", "hint": "Please run `secco init` to create a new `.seccorc` file." } }
```

`mode` is `"copy"` when files were copied into `node_modules` and `"verdaccio"` when the packages were published to the local Verdaccio registry and installed from there. Exit codes are the same as without `--json`, so check `ok` instead: a run that finds nothing to do exits with code 0 but reports `"ok": false`.
