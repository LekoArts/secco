---
'secco': patch
---

Resolve `workspace:` and `catalog:` specifiers and pin published siblings in `peerDependencies` and `optionalDependencies`, not only `dependencies`, so packages published from a monorepo install in the destination project.
