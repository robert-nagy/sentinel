# Contributing to sentinel

Thanks for helping. This guide covers the workflow; the design lives in
[docs/PLAN.md](docs/PLAN.md) and the [ADRs](docs/adr).

## Setup

```sh
npm ci
npm run check      # lint + format check + typecheck + unit tests
npm run build      # bundle to dist/ with tsup
npm run test:e2e   # built CLI (build first) + plugin install from the marketplaces
```

Node.js ≥ 22 and git are required; `gh` is needed for anything that touches pull requests.

## Branches and pull requests

- Branch from `main`; never push to it. Use a short, typed name such as `feat/…`, `fix/…` or
  `docs/…`.
- One logical change per PR. Describe what changed and why, and note any deviation from the plan.
- CI must be green on Ubuntu, macOS and Windows (Node 22 and 24), plus lint, format, typecheck and
  CodeQL. The coverage gate is 85% lines.
- A human merges. Do not merge your own PR without review where review is available.

## Changesets

Every user-facing change needs a changeset: run `npm run changeset`, pick the bump and describe the
change, and commit the generated file with the PR. Docs-only and test-only changes need none.
On merge to `main` the Release workflow opens a "chore: version packages" PR; merging it tags
`vX.Y.Z` and creates a GitHub Release. Nothing is published to npm
([ADR-0006](docs/adr/0006-marketplace-distribution.md)).

## Code, tests and lint

- TypeScript, strict. ESLint uses `strictTypeChecked`; Prettier (print width 100) is enforced by
  `npm run format:check`. `npm run format` fixes formatting.
- sentinel never calls an LLM ([ADR-0002](docs/adr/0002-no-llm-calls.md)). Rules belong in
  deterministic code and tests, not in prompt text alone.
- Core logic takes its file system, process runner and clock as injectable dependencies so tests
  need no real GitHub. Unit tests live in `test/unit`; `test/e2e` runs the built CLI and, in
  `plugin-install.test.ts`, stages the plugin from each marketplace catalog as the `release` branch
  would hold it and runs every skill's bundle, built from the commit under test (it also does a real
  `claude plugin install` into a throwaway config dir when the `claude` CLI is on PATH).
- Exit codes are part of the contract: see the table in the [README](README.md#exit-codes).

## The plugin and its bundle

The repository is the plugin marketplace. `plugins/sentinel/skills/*` holds the skills, and each
installed skill folder carries a copy of the CLI as `scripts/sentinel.mjs`. Marketplaces install
by cloning git without a build step, so the bundle has to be committed, but only on the
`release` branch, which the catalogs point at. Rules
([ADR-0006](docs/adr/0006-marketplace-distribution.md),
[ADR-0009](docs/adr/0009-bundle-out-of-feature-prs.md)):

- **No PR carries the bundle.** The copies are git-ignored on `main`. `npm run build:plugin`
  writes them locally, so you can load the plugin from your checkout (for example with
  `claude --plugin-dir plugins/sentinel`). `npm run check:plugin` fails if git tracks one.
- **Add a command and the skill step that calls it in the same PR.** The skill lint test runs
  every command a skill names against a fresh build of `src/` (`test/global-setup.js` builds it
  in about half a second), so nothing needs rebuilding by hand.
- **Releases build the bundle.** After the changesets version PR merges, `release.yml` runs
  `scripts/publish-release.js`. It commits `main`'s files plus the bundle to `release` and tags
  that commit `vX.Y.Z`. `release-verify.yml` then fails if that commit differs from its `main`
  commit in anything but the bundle, or if the bundle differs from a fresh build.
- **Hand-written vs generated.** `.claude-plugin/marketplace.json` and
  `plugins/sentinel/.claude-plugin/plugin.json` are written by hand. The Codex, Cursor and Agent
  Plugins manifests and `schema/config.json` are generated; do not edit them.
- **`npm run check:plugin`** builds the bundle and checks the plugin against it: derived
  manifests match, versions agree, the schema matches, the catalog points at the `release`
  branch of this repository, and git tracks no bundle copy.

If your merge conflicts in a generated manifest, resolve it by running `npm run build:plugin`
again.

## Core PRs and skill PRs

No PR carries the bundle, so core PRs (code and tests, no skill) and skill PRs (a new or changed
`SKILL.md`) can be open together and merge in any order
([sequencing in the plan](docs/PLAN.md)). A skill ships in the same milestone as the CLI command
it calls.

## Skills

A skill is a folder with `SKILL.md`: the `name` equals the folder name (lowercase, hyphenated) and
`description` is at most 1024 characters. Skills invoke the CLI by a path relative to their own
folder (`node scripts/sentinel.mjs <command>`), repeat every guardrail, and reach the issue tracker
only through `sentinel issue resolve`; they must not hard-code `gh issue`, `glab issue` or tracker
REST calls. The lint tests in `test/unit/skills.test.ts` enforce this.

## Code of conduct

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md). Report security issues
privately, as described in [SECURITY.md](SECURITY.md).
