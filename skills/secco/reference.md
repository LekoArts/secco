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

| Event | Meaning |
| --- | --- |
| `{"event":"ready","mode","packages","copiedFiles"}` | Initial scan done, edits are copied from now on |
| `{"event":"copied","package","file"}` | A changed file was copied (`file` is relative to the package) |
| `{"event":"warning","message","hint?"}` | Needs attention, e.g. dependencies changed: stop and rerun secco |
| `{"event":"error","error":{"message","hint?"}}` | A copy failed, secco keeps watching |
| `{"event":"exit","ok", …}` | Last line. `signal` when stopped, `error` when it failed |
