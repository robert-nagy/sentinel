---
'@robert-nagy/sentinel': patch
---

The plugin now installs from the `release` branch, which holds each release with its bundled
CLI. `main` no longer carries the 10 bundle copies, so pull requests contain only hand-written
changes (ADR-0009).

Claude Code, Codex and VS Code installs need no change: the marketplace catalogs point at
`release`. Cursor users must switch to `release` themselves: set a team marketplace to track that
branch, or replace a `plugins/sentinel` folder linked to a `main` checkout with a copy from it.
