# ADR-0009: Keep the generated bundle out of pull requests

- **Status:** Proposed
- **Date:** 2026-11-28
- **Issue:** [#45](https://github.com/robert-nagy/sentinel/issues/45)
- **PRD:** [bundle-out-of-feature-prs](../prd/bundle-out-of-feature-prs.md)
- **Amends:** [ADR-0006](0006-marketplace-distribution.md), decision 6 and its Consequences

## Context

ADR-0006 commits the CLI bundle, `sentinel.mjs`, to `main` in all 10 skill folders. Only the
version PR is meant to rebuild it. One exception breaks that rule in practice: a PR whose skills
name a new CLI command must rebuild the bundle. `test/unit/skills.test.ts:106` enforces the
exception by running every command a skill names against the committed copy.

The exception exists for a reason. Marketplaces install from the default branch, so a skill on
`main` that names a command the committed bundle lacks is broken for anyone who installs between
the merge and the next release.

What it costs, measured:

- PR #41 changed 94 500 lines. About 88 900 of them (94%) were the 10 bundle copies, each
  1 179 039 bytes. The hand-written change was 5 467 insertions and 114 deletions.
- PRs that rebuild the bundle conflict with each other on all 10 files. PRs #31 and #32 both
  needed "Merge main into …" commits.
- The version PR rewrites the same 10 files again, so the bundle is never really reviewed.
  Nobody reads 31 000 generated lines.

Facts that limit the options (checked 2026-11-28 against the tools' docs):

- **Claude Code**: plugin sources in `.claude-plugin/marketplace.json` can be `github`
  (`repo`, `ref`, `sha`), `url` or `git-subdir` (`url`, `path`, `ref`, `sha`). Adding the
  marketplace as `owner/repo` reads the default branch. Installed plugins are copied to a cache
  keyed by the manifest `version`, so a new commit with the same version is no update. A symlink
  that leads outside the plugin is rejected.
- **Codex**: `.agents/plugins/marketplace.json` accepts `url` and `git-subdir` sources with
  `ref` or `sha`, and `codex plugin marketplace add owner/repo@ref`. Installs are cached by
  version.
- **VS Code / Copilot**: reads the Claude catalog and accepts `owner/repo#<ref>`. The docs on
  plugin-entry source types point to Claude Code's.
- **Cursor**: there is no self-serve git install for individuals (ADR-0006). Whether
  `.cursor-plugin/marketplace.json` accepts git sources with a ref is **unverified**: the
  reference page returned 404 on 2026-11-28.
- `sentinel setup --learn-verify` writes a workflow for users' repositories that downloads
  `plugins/sentinel/skills/sentinel-sdlc/scripts/sentinel.mjs` from
  `raw.githubusercontent.com/robert-nagy/sentinel/<tag or commit>/`
  (`src/core/workflows.ts:250-283`). Every release tag must keep serving that path.
- Our own `sentinel-lessons.yml` runs on `pull_request_target` with the bundle from the base
  branch. It must never build or run code from the pull request.
- A fresh bundle builds in 0.49 s locally (`npx tsup --config tsup.bundle.config.ts`).

## Options

Each option is scored on four things: bundle lines in a feature PR, marketplace installs,
the release flow, and the trust boundary of `sentinel-lessons.yml`.

| Option                                 | Summary                                                                                                                                                                                                                                                | Bundle lines in a feature PR                  | Marketplace installs                                                                                                                                             | Release flow                                                                                         | `sentinel-lessons.yml`                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **A. Check against a fresh build**     | Skill-command tests and the plugin-install E2E run `dist-bundle/sentinel.mjs` built from the PR. Only the version PR writes the committed copies.                                                                                                      | 0                                             | **Breaks between releases**: a new install from `main` gets skills that name commands the committed bundle lacks. That is the gap the ADR-0006 exception closes. | unchanged                                                                                            | unchanged: still runs the committed bundle on `main`                                                     |
| **B. One committed copy**              | Track one bundle, for example `plugins/sentinel/scripts/sentinel.mjs`, and have skills reach it through `../../scripts/` or a symlink.                                                                                                                 | about 31 000, a 10× cut but not 0             | Breaks ADR-0006 decision 5, that each skill folder is self-contained. Git symlinks become text files on Windows checkouts without `core.symlinks`.               | unchanged                                                                                            | path change only                                                                                         |
| **C. Bundle only on a release branch** | `main` carries no bundle (`plugins/**/scripts/sentinel.mjs` is git-ignored). The release job builds the plugin and commits it to a `release` branch. It tags that commit `vX.Y.Z`. The catalogs on `main` point their plugin source at `ref: release`. | 0, and 0 in the version PR too                | Users get only released skills and the bundle built for them, so there is never a gap. Works in Claude Code, Codex and VS Code. **Cursor unverified.**           | The release job writes `release` and the tag. The version PR only bumps versions and the changelog.  | Copies the bundle from `origin/release`, which is released and trusted code. The PR's code is never run. |
| **D. Mark the bundle as generated**    | Add `plugins/**/scripts/sentinel.mjs linguist-generated=true` to `.gitattributes`.                                                                                                                                                                     | still about 88 900, but GitHub collapses them | unchanged                                                                                                                                                        | unchanged                                                                                            | unchanged                                                                                                |
| **E. Bot rebuild after merge**         | Feature PRs skip the bundle. A workflow on every push to `main` rebuilds it and commits it back.                                                                                                                                                       | 0                                             | Gap of minutes per merge                                                                                                                                         | Needs a token that can push to protected `main`, or a second PR per merge that a human has to merge. | unchanged                                                                                                |

Rejected:

- **A alone** gives up the guarantee that ADR-0006's exception exists for.
- **B** cuts the noise but leaves 31 000 lines per PR and gives up self-contained skill folders.
- **D alone** hides the diff but keeps the conflicts and the reviewer's context cost.
  `gh pr diff` and `git diff` still show every line.
- **E** needs either a bypass of branch protection or a human merge per feature PR.

## Decision (proposed)

Adopt **option C**, with option A's fresh-bundle checks on PRs:

1. **`main` carries no bundle.** `plugins/sentinel/skills/*/scripts/sentinel.mjs` is
   git-ignored and removed from `main`. Developers run `npm run build:plugin` to get a local,
   installable plugin.
2. **PR checks use a fresh build.** `test/unit/skills.test.ts` and
   `test/e2e/plugin-install.test.ts` build `dist-bundle/sentinel.mjs`, or take it from
   `SENTINEL_BUNDLE`, and copy it into the plugin copy they test. A skill that names a command
   `src/` lacks still fails the PR (PRD FR-4).
3. **Feature PRs cannot add the bundle back.** A CI step fails any PR that adds a path matching
   the bundle glob (PRD FR-5). Since no PR should ever carry the bundle under option C, the
   version PR gets no exemption.
4. **The release job publishes to `release`.** After the version PR merges, `release.yml`
   builds the plugin from `main`. It commits the tree of `main` plus the 10 bundle copies to the
   `release` branch, always as a fast-forward and never a force-push, and tags that commit
   `vX.Y.Z`. The tag path that users' `sentinel-lessons.yml` downloads stays valid.
5. **Catalogs point at `release`.** The hand-written `.claude-plugin/marketplace.json` uses a
   `git-subdir` source (`url` = this repository, `path` = `plugins/sentinel`,
   `ref` = `release`). The generator derives the same for Codex. Cursor keeps a relative source
   until its git-source support is verified. Cursor users install from a local checkout of
   `release`, as ADR-0006 already describes for its team or local-folder path.
6. **Anyone can rebuild the bundle and check it.** A workflow on push to `release` rebuilds the
   bundle from that commit's `src/` and fails when its sha256 differs from the committed copies
   (`build-plugin.js --verify-fresh`).
7. **`sentinel-lessons.yml` reads `origin/release`.** For sentinel's own repository, the
   workflow takes the bundle from the `release` branch instead of the `main` checkout.

**Interim step:** apply option D now. It is one line and helps until C ships, and it costs
nothing afterwards.

**Fallback:** if the Cursor check in decision 5 shows that no Cursor install path can read
`release`, fall back to A plus D. Accept the gap between merge and release, and keep it short
by merging the version PR within 24 hours of a feature PR that adds a skill command.

## Consequences

- Feature and version PRs hold only hand-written changes (PRD NFR-1). Two PRs that both add CLI
  commands no longer conflict on generated files.
- Users who add the marketplace get exactly the last release, skills and bundle from the same
  build. ADR-0006's note that "skills on `main` can be ahead of the committed bundle" no longer
  applies to users.
- Installing from `main` directly (`--plugin-dir`, a local checkout) needs
  `npm run build:plugin` first.
- The `release` branch and tags are written by `GITHUB_TOKEN` in `release.yml`, which already
  holds `contents: write`. No new secret is needed. The `release` branch needs a ruleset that
  allows only GitHub Actions to push and blocks force-pushes and deletion.
- Released bundles are no longer in any PR. Today they are in one, but nobody can review
  31 000 generated lines anyway. Decision 6 replaces that nominal review with a check anyone
  can repeat.
- The four existing catalogs and the plugin-install E2E change shape (relative path to
  `git-subdir`). The E2E rewrites the source to the local copy so that it tests the PR's code.

## Open items before acceptance

- Verify Cursor's catalog source types (team marketplace and local folder).
- Smoke-test `git-subdir` with `ref: release` in Claude Code, Codex and VS Code on a fork.
- Decide whether `release` is a branch name we keep or `stable`.
