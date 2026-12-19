---
"secco": patch
---

Polish the `--json` output of `--scan-once` runs:

- Warnings from the local Verdaccio registry now show up on stderr instead of being dropped.
- If publishing, installing, or clearing stale files fails during the initial scan, secco logs the error, cleans up, and exits with code 1. The JSON result now carries the real error message instead of only `secco exited with code 1`.
- Flag errors are reported as JSON for every spelling of the flag that yargs accepts (`--json=true`), and not for `--no-json` or a `--json` after `--`.
