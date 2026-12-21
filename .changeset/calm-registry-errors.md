---
"secco": patch
---

secco now keeps watching when publishing to or installing from the local Verdaccio registry fails at startup. It logs the error, reports it as an `error` event under `--json`, and still copies later changes. Restart secco to install again. `--scan-once` exits with code 1 for these failures, including when the local registry doesn't start. Previously that case exited with code 0.

The `--force-verdaccio` help text no longer says that it turns off watching.
