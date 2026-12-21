---
name: secco
description: Tests unpublished changes of a local npm package inside another project with the secco CLI, by copying the package's files into the project's node_modules or publishing them to a temporary local Verdaccio registry. Use when the user wants to try library changes in an app, test a local or unpublished package in another project, link a local package without npm link, or mentions secco, .seccorc, or Verdaccio.
---

# secco

secco copies a local package (the **source**) into another project (the **destination**) so the destination runs the unpublished code. When copying isn't enough (destination workspaces, changed dependencies), it publishes the source to a temporary local Verdaccio registry and installs from there.

## Rules

- Run secco inside the destination (the project that depends on the library), not in the source.
- Always run `secco --scan-once --json`. Never run bare `secco`: it starts a watch mode that never exits. Only if you can manage background processes, `secco --json` watches and prints one event per line (see [reference.md](reference.md)).
- Decide success by the `ok` field of the JSON result. Some failures exit with code 0.
- Let secco do the linking. Don't use `npm link`, symlinks, or copy files into `node_modules` by hand, and don't edit the lockfile.
- Under `--scan-once --json`, stdout holds exactly one JSON line; logs go to stderr. Keep stderr for diagnosis.

`--json` needs a recent secco: check that `secco --help` lists it. If `secco` is missing or too old, use `npx -y secco@latest` in place of `secco`. Unknown flags fail with exit code 1 (often with a "Did you mean" hint), so fix the flag instead of retrying.

## Setup checklist

```
- [ ] 1. Find the source path (absolute) and the destination directory
- [ ] 2. Check the source package name is a dependency in the destination's package.json
- [ ] 3. Configure the source path without prompts
- [ ] 4. Run secco and check the result
```

**Step 2:** secco only handles source packages that the destination already lists in `dependencies` or `devDependencies`. If it's missing, add it (any version range, e.g. the source's current version) and tell the user you changed `package.json`.

**Step 3:** pick one:

```shell
# Persistent: writes .seccorc in the current directory
secco init --source=/absolute/path/to/library --yes

# One-off: no file written
SECCO_SOURCE_PATH=/absolute/path/to/library secco --scan-once --json
```

The path must be absolute. `secco init` without `--yes` and `--source` fails in non-interactive shells.

## Run → check → fix loop

1. Run `secco --scan-once --json` in the destination.
2. Parse the one stdout line:
   - `{"ok":true,...}`: continue (run the destination's build, tests, or start script).
   - `{"ok":false,"error":{"message":...,"hint":...}}`: read `message` and `hint`, fix the cause, rerun.
3. After editing the source again, rerun step 1. Repeat runs that only copy files usually take under a second.

Common errors and fixes:

| `error.message` starts with | Fix |
| --- | --- |
| `No .seccorc file found` | Do step 3 of the checklist |
| `You haven't got any source dependencies` / `No packages to watch` | Add the source package to the destination's `package.json` (step 2) |
| `Couldn't find package.json in <path>` | The source path is wrong; point it at the library's root |
| `No package.json found` | You're not in the destination directory |
| `Failed to detect package manager` | Add a `packageManager` field or a lockfile to the destination |
| `can't install packages with deno` | secco only installs with npm, pnpm, Yarn or Bun; tell the user instead of working around it |

For the full result shapes, all flags, and environment variables, see [reference.md](reference.md).

## Copy mode vs. Verdaccio mode

`mode` in the result says which one ran:

- `"copy"`: files were copied into `node_modules/<package>`. The destination's `package.json` stays as it is. If the package wasn't installed yet, secco first runs a normal install from the public registry.
- `"verdaccio"`: secco published the source with a temporary version like `1.2.3-secco-<id>` and installed it. It switches to this on its own when the destination uses workspaces or the source's dependencies changed; `--force-verdaccio` forces it. It takes several seconds.

After a Verdaccio run, the destination's `package.json` (in workspaces: every package that depends on the source) and lockfile point at the temporary `-secco-` version. With Yarn Berry, secco also edits `.yarnrc.yml` (`npmRegistryServer` pointing at the stopped local registry, among others). Tell the user these changes must not be committed. When done, run `secco restore` in the destination (same directory as the secco run): it sets only those dependency versions back, restores the lockfile and `.yarnrc.yml`, keeps any other `package.json` edits, and reinstalls. If it exits 1, read the error it prints (add `--verbose` for the package manager output), fix it, and run `secco restore` again.

## Cleanup

When it exits, including on Ctrl+C or SIGTERM, secco restores the source's `package.json`, removes its temporary `.npmrc` entries, and stops the local registry. Nothing needs to be cleaned up in the source. To go back to the published package in a copy-mode destination, reinstall it with the destination's package manager.
