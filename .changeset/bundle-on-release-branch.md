---
'@robert-nagy/sentinel': patch
---

The plugin now installs from the `release` branch, which holds each release with its bundled
CLI. `main` no longer carries the 10 bundle copies, so pull requests contain only hand-written
changes (ADR-0009). Existing installs need no change: the marketplace catalogs point at `release`. Cursor
users copy `plugins/sentinel` from the `release` branch.
