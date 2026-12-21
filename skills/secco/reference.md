# secco reference

Requires a secco release that supports `--json`. Check with `secco --help`.

## Contents

- JSON result
- Exit codes
- Flags
- Commands
- Environment variables
- Config file

## JSON result

`secco --scan-once --json` prints exactly one line to stdout when it exits. All logs go to stderr.

Success:

```json
{ "ok": true, "mode": "copy", "packages": ["my-lib"], "copiedFiles": 12 }
```

| Field | Meaning |
| --- | --- |
| `mode` | `"copy"` (files copied into `node_modules`) or `"verdaccio"` (published to the local registry and installed) |
| `packages` | Source packages secco handled in this run |
| `copiedFiles` | Number of files copied. `0` when Verdaccio installed everything |

Failure:

```json
{ "ok": false, "error": { "message": "No `.seccorc` file found in /path/to/app", "hint": "Please run `secco init` to create a new `.seccorc` file." } }
```

`hint` is omitted when secco has no suggestion. Always branch on `ok`, not only on the exit code: a run that finds nothing to do (`No packages to watch`) exits with code 0 but reports `"ok": false`.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Run finished (check `ok` under `--json`) |
| `1` | Error: config, usage, unknown flag, publish or install failure |
| `130` / `143` | Stopped by SIGINT / SIGTERM, after cleanup |

## Flags

| Flag | Meaning |
| --- | --- |
| `-s`, `--scan-once` | Copy or publish once, then exit. Without it secco watches forever |
| `--json` | Print JSON on stdout and logs on stderr: one result with `--scan-once`, otherwise one event per line (see below) |
| `-f`, `--force-verdaccio` | Always publish to the local Verdaccio registry instead of copying |
| `--verbose` | Debug logs and package manager output (on stderr under `--json`, where an install from the public registry shows its output only if it fails) |
| `-h`, `--help` | Show help |
| `-v`, `--version` | Show the version |

Unknown flags exit with code 1, with a "Did you mean" suggestion when a known flag is close.

## Commands

| Command | Meaning |
| --- | --- |
| `secco` | Default: handle every source package the destination depends on |
| `secco packages <name...>` | Only handle the listed source packages (they still have to be dependencies of the destination) |
| `secco init --source=<absolute path> --yes` | Write `.seccorc` without prompts |
| `secco restore` | After a Verdaccio run: put back the destination's original dependency versions, lockfile and `.yarnrc.yml`, then reinstall. Prints `Nothing to restore.` and exits 0 if there's nothing to undo. No `--json` |

## Environment variables

| Variable | Meaning |
| --- | --- |
| `SECCO_SOURCE_PATH` | Absolute source path. Used instead of `.seccorc` |
| `SECCO_VERDACCIO_PORT` | Port of the local registry (default `4873`). Set a free port when runs happen in parallel |
| `VERBOSE` | Same as `--verbose` |

## Config file

`.seccorc` in the destination, INI format:

```ini
source.path=/absolute/path/to/library
```

`source.path` is the only key. The source can be a single package or a monorepo with workspaces.

## Watch mode events

`secco --json` (without `--scan-once`) keeps watching and prints one JSON object per line on stdout. Only use it if you can run it as a background process and stop it later (`SIGTERM`).

| `event` | Fields | Meaning |
| --- | --- | --- |
| `ready` | `mode`, `packages`, `copiedFiles` | Initial scan done, edits are copied from now on. Check for `error` events before it |
| `copied` | `package`, `file` | A changed file was copied (`file` is relative to the package) |
| `warning` | `message`, optional `hint` | Needs attention, e.g. dependencies changed: stop and rerun secco |
| `error` | `error.message`, optional `error.hint` | A copy or local registry publish failed, secco keeps watching |
| `exit` | `ok`, optional `signal`, `error` when `ok` is false | Always the last line. If secco fails to start, it comes instead of `ready` |

```jsonl
{"event":"ready","mode":"copy","packages":["my-lib"],"copiedFiles":12}
{"event":"copied","package":"my-lib","file":"dist/index.js"}
{"event":"exit","ok":true,"signal":"SIGTERM"}
```
