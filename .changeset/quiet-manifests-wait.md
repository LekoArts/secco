---
"secco": patch
---

Watch mode no longer copies a `package.json` whose dependencies were added or changed, so the next `secco` run detects the change and installs the new dependencies. secco now tells you to restart it when that happens.
