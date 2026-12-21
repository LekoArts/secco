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

At startup, always publish the source packages to the local Verdaccio registry and install them, instead of copying their files into `node_modules`. This is helpful for ensuring in e.g. End-To-End test environments that the package installation is correct. Without [`--scan-once`](#--scan-once), secco keeps watching afterwards and copies later changes like usual.

## `--json`

- **Commands:** `secco`, `secco packages`

Print JSON to stdout and send all logs to stderr. With `--scan-once` you get a single result when the run finishes, in watch mode one event per line.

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

### Watch mode events

Without `--scan-once`, secco prints one JSON object per line ([NDJSON](https://github.com/ndjson/ndjson-spec)) while it watches. Every object has an `event` field:

| Event | When | Fields |
| --- | --- | --- |
| `ready` | The initial scan, install, and copies are done. Failures along the way come as `error` events before it | `mode`, `packages`, `copiedFiles` (files copied so far) |
| `copied` | A changed file was copied after `ready` | `package`, `file` (path inside the package) |
| `warning` | Something needs your attention, e.g. a package's dependencies changed and secco has to be restarted to install them | `message`, optional `hint` |
| `error` | Something failed but secco keeps watching, e.g. a file couldn't be copied or publishing to the local registry failed | `error` with `message` and optional `hint` |
| `exit` | Always the last line | `ok`, `signal` when a signal stopped secco, and `error` when secco failed. Only `SIGINT`/`SIGTERM` count as `ok: true` |

```jsonl
{"event":"ready","mode":"copy","packages":["my-lib"],"copiedFiles":12}
{"event":"copied","package":"my-lib","file":"dist/index.js"}
{"event":"exit","ok":true,"signal":"SIGTERM"}
```
