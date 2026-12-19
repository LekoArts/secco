---
"secco": patch
---

Make secco considerably faster:

- Packages that need to be published to the local Verdaccio registry are now published in parallel. Publishing 40 packages of a monorepo went from ~24s to ~6s.
- Verdaccio keeps the packages it downloaded from npm between runs, so installs from the local registry no longer re-download every dependency. A run with `--force-verdaccio` in an app with ~200 dependencies went from ~10.5s to ~5s.
- Commands that don't need the local registry (e.g. `secco --version`) start ~3x faster, because Verdaccio is only loaded when it is needed.
- Copying files into `node_modules` is about twice as fast for large monorepos.
- Packages nested inside another package's directory now receive their own files, instead of the files being copied into the outer package.
- With Bun, running secco again shortly after a previous run no longer fails with "No version matching … found".
