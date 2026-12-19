---
"secco": minor
---

Make secco safer to drive from scripts and AI coding agents:

- Unknown or mistyped flags now exit with code 1 and suggest the closest flag (e.g. `--scan-onc` → `Did you mean --scan-once?`). Previously they were ignored, so a typo could silently start the never-ending watch mode.
- New `--json` flag for `--scan-once` runs: secco prints one JSON result to stdout (`{"ok":true,"mode":"copy","packages":[...],"copiedFiles":12}`, or `{"ok":false,"error":{...}}` on failure) and sends all logs to stderr.
- When watch mode starts without a terminal, secco prints a hint to stderr on how to stop it, or to use `--scan-once` instead.

A new [Coding agents](https://secco.lekoarts.de/guide/coding-agents/) guide explains how to set up your agent, including the secco agent skill (`npx skills add LekoArts/secco`).
