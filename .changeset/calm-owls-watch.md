---
"secco": minor
---

`--json` now works in watch mode. Without `--scan-once`, secco prints one JSON event per line on stdout (`ready`, `copied`, `warning`, `error`, and a final `exit`) and keeps all logs on stderr, so scripts and coding agents can follow a long-running watch.
