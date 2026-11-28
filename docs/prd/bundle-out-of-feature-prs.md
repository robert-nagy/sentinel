# PRD: Keep the generated sentinel.mjs bundle out of feature and bug PRs

> Slug: bundle-out-of-feature-prs | Created: 2026-11-27 | Issue: #45

## 1. Context & Problem Statement

sentinel ships its CLI as one generated file, `sentinel.mjs`, copied into each of the 10 skill folders under `plugins/sentinel/skills/*/scripts/` (ADR-0006, decision 5). Each copy is 1 179 039 bytes, about 31 000 lines. ADR-0006 decision 6 says feature PRs never touch the bundle and only the changesets "version packages" PR rebuilds it. But its Consequences section adds an exception: a PR whose skills name a new CLI command must rebuild the bundle in the same PR. The test `test/unit/skills.test.ts:106` ("only names CLI commands the committed bundle has") enforces that exception. It runs every command a skill names against the committed copy.

So every feature or bug PR that adds a CLI command and a skill step calling it rewrites all 10 copies. PR #41 (commit `c3de8e9`) is the measured example: 74 100 insertions and 20 409 deletions over 62 files. Only 5 467 insertions and 114 deletions were hand-written source, tests and docs. About 88 900 of the 94 500 changed lines (94%) were generated bundle.

That costs the people who work on sentinel on every such PR:

- Maintainers reviewing the PR scroll past or filter out tens of thousands of generated lines, and GitHub collapses or truncates the diff.
- The `sentinel-reviewer` sub-agent and the `sentinel-review` skill spend context window on the bundle.
- Any two open PRs that both rebuild the bundle conflict on all 10 files, so the second one to merge must rebuild again.

It needs solving now because milestone work (M10 and later) adds CLI commands in most PRs, so the cost repeats on almost every feature PR.

User stories, from issue #45:

- As a maintainer reviewing a feature or bug PR, I want the diff to hold only hand-written changes, so that I can review it without wading through regenerated copies of `sentinel.mjs`.
- As a contributor, I want to add a CLI command and the skill that uses it in one PR without rebuilding the bundle, so that my PR does not conflict with every other PR that touches the CLI.

The work has two parts: an investigation that compares options and records a decision (FR-1, FR-2), then applying the chosen option (FR-3 to FR-6).

Definitions used below:

- **Bundle**: the output of `npx tsup --config tsup.bundle.config.ts`, written to `dist-bundle/sentinel.mjs`, and its copies in the skill folders.
- **Committed bundle**: the copies tracked in git under `plugins/sentinel/skills/*/scripts/sentinel.mjs`.
- **Fresh bundle**: `dist-bundle/sentinel.mjs` built from the `src/` of the commit under test.
- **Feature PR**: any pull request to `main` other than the changesets version PR from branch `changeset-release/main`.
- **Version PR**: the PR titled `chore: version packages` that `.github/workflows/release.yml` opens from `changeset-release/main`.

Non-goals:

- Changing what the bundle contains or how tsup builds it.
- Shrinking the bundle itself (minification, dependency pruning). That may become a follow-up issue.
- Changing how users install the plugin (git clone from a marketplace, with no build step).

Background to read: issue #45; `docs/adr/0006-marketplace-distribution.md:59-68` and `:89-93`; `scripts/plugin-lib.js`; `scripts/build-plugin.js`; `.github/workflows/ci.yml`, `release.yml` and `sentinel-lessons.yml`; `.github/codeql/codeql-config.yml:6`.

## 2. Functional Requirements

### FR-1: Compare at least three options

The investigation writes a comparison of at least three ways to keep the committed bundle out of feature PRs. Each option is scored on 4 axes: lines of bundle diff in a feature PR, marketplace git installs, the release flow, and the trust boundary of `sentinel-lessons.yml`. Candidate options:

- **A. Check against a fresh build.** `test/unit/skills.test.ts` and the plugin-install E2E run the fresh bundle instead of the committed one. Only the version PR writes the committed copies.
- **B. Commit one copy.** Track a single bundle (for example `plugins/sentinel/scripts/sentinel.mjs`) and copy it into the skill folders at release. This needs a check that the host tools still load each skill folder on its own.
- **C. Bundle only on a release ref.** `main` carries no bundle. The release job commits it to a `release` branch or tag, and the marketplace manifests point there.

- Given the current setup described in section 1
- When the investigation is done
- Then `docs/adr/0010-bundle-out-of-feature-prs.md` (or the next free ADR number) holds a table with at least 3 options, each with a value for the 4 axes

### FR-2: Record one decision

The comparison names one recommended option and records it as a new ADR that amends ADR-0006 decision 6 and its Consequences.

- Given the FR-1 comparison
- When the ADR is merged
- Then it has status `Accepted`, names exactly one chosen option, and ADR-0006 links to it from decision 6

### FR-3: A feature PR that adds a command leaves the bundle alone

With the chosen option applied, a feature PR can add a CLI command under `src/` and a skill step that calls it with no change to any file named `sentinel.mjs`.

- Given `main` with the chosen option applied
- When a PR adds the command `sentinel example ping` under `src/` and a line `node scripts/sentinel.mjs example ping --json` to one `SKILL.md`, and changes no `sentinel.mjs`
- Then the CI jobs `quality`, `test` and `plugin-install` all finish with status `success`

### FR-4: Skills still cannot name a command that does not exist

The check behind `test/unit/skills.test.ts:106` keeps failing when a skill names a command that is absent from the bundle the check runs against.

- Given `main` with the chosen option applied
- When a PR adds `node scripts/sentinel.mjs nosuch command --json` to a `SKILL.md` and adds no such command to `src/`
- Then the `test` job fails, and its output names the skill and `sentinel nosuch command`

### FR-5: Pull requests that add the bundle are rejected

`main` carries no bundle under the chosen option (ADR-0010), so CI blocks any PR that makes git track one again. This includes the version PR. The rule is enforced instead of only documented.

- Given a PR whose head tracks any path matching `plugins/*/skills/*/scripts/sentinel.mjs`
- When CI's `quality` job runs `npm run check:plugin`
- Then the step exits 1 and prints, for each tracked path, `<path> is tracked: pull requests must not add the generated bundle; the release job builds it (ADR-0010)`
- Given a PR that tracks no bundle copy but has them on disk from `npm run build:plugin`
- When CI's `quality` job runs `npm run check:plugin`
- Then the step exits 0

### FR-6: Installs from the catalogs still work after a release

After the version PR merges, a marketplace install through the catalogs on the default branch gets, in every skill folder, a bundle that has every command its `SKILL.md` names and that reports the released version.

- Given the version PR for version `X.Y.Z` has merged to `main`
- When `release.yml` runs `scripts/publish-release.js`, `release-verify.yml` runs `node scripts/build-plugin.js --verify-fresh` on `release`, and the plugin-install E2E stages the plugin as `release` holds it
- Then every skill's `scripts/sentinel.mjs` on `release` reports `X.Y.Z` from `--version`, every command its `SKILL.md` names prints its own `Usage: sentinel <command>` help, and the `vX.Y.Z` tag points at that `release` commit

## 3. Non-Functional Requirements

- NFR-1: Diff size: in a feature PR made with the chosen option, 0% of changed lines are under `plugins/sentinel/skills/*/scripts/sentinel.mjs` (0 kB of bundle diff), compared with 94% in PR #41.
- NFR-2: CI duration: building the fresh bundle in CI adds at most 60 s to the wall-clock time of each `test` matrix job, measured as the median of 5 runs on `ubuntu-latest`.
- NFR-3: Install size: the plugin a marketplace install receives is at most 10 × 1.2 MB = 12 MB of bundle copies, so an install is no larger than it is today.
- NFR-4: Release lag: the committed bundle on `release` matches a fresh build of `src/` at every `vX.Y.Z` tag. `--verify-fresh` reports 0 problems on 100% of tagged commits.
- NFR-5: Platforms: the fresh-build check passes in 100% of the 6 `test` matrix jobs (`ubuntu-latest`, `macos-latest` and `windows-latest`, each on Node 22 and 24).

## 4. Security

Authentication: the work adds no user-facing service. GitHub Actions jobs authenticate with the workflow's `GITHUB_TOKEN`. No new secret or personal access token is introduced.

Authorisation (RBAC), per resource:

| Resource                                 | Who may write it                                                 | Enforced by                                                 |
| ---------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------- |
| Committed bundle copies (`release` only) | `scripts/publish-release.js` in `release.yml`, as `GITHUB_TOKEN` | FR-5 check on `main`; a ruleset on `release` (ADR-0010)     |
| `main`                                   | maintainers, through a merged PR                                 | branch protection (unchanged)                               |
| `release` branch                         | GitHub Actions only, no force-push, no deletion                  | `git push` without force; a ruleset on `release` (ADR-0010) |
| `vX.Y.Z` tags and GitHub Releases        | `release.yml` with `contents: write`                             | job permissions (unchanged)                                 |
| CI jobs that build the fresh bundle      | read-only: `permissions: contents: read`                         | workflow-level `permissions` block                          |

Trust boundary: `sentinel-lessons.yml` runs on `pull_request_target` and executes the released bundle from a checkout of the `release` branch. It must keep doing so, and must never build or run code from the pull request, because that job holds a token that can read PRs on the base repository. Any option that has `sentinel-lessons.yml` build `src/` is rejected in FR-1.

Supply chain: users run the bundle on `release` without a build step, so it is code they trust from the repository. Only the release job writes it, from the `src/` of a `main` commit that a maintainer merged, and `release-verify.yml` fails when the release commit differs from that `main` commit in anything but the bundle copies, or when a copy differs from a fresh build. CodeQL keeps excluding the generated bundle (`.github/codeql/codeql-config.yml:6`) and keeps scanning `src/`, which the bundle is built from.

Input validation: the FR-5 check takes no input from the pull request. It lists tracked files with `git ls-files -- plugins/*/skills/*/scripts/sentinel.mjs` in the PR checkout and prints only their paths, never file contents. `scripts/publish-release.js` takes its version from `package.json`, which a maintainer-merged version PR wrote. It passes every value to `git` and `gh` as a separate argument, never through a shell.

## 5. Data Models

- **BundleArtifact**: path (string, `dist-bundle/sentinel.mjs` or `plugins/sentinel/skills/<skill>/scripts/sentinel.mjs`), sha256 (64 hex characters), version (semver string reported by `--version`), sizeBytes (integer). Every copy on `release` equals the fresh build (checked by `verifyFresh`).
- **SkillCommandRef**: skill (directory name under `plugins/sentinel/skills/`), chain (array of command words, for example `["issue", "lint"]`), taken from `node scripts/sentinel.mjs <chain>` in `SKILL.md` by `commandChains()` in `test/unit/skills.test.ts`.
- **OptionAssessment** (in the ADR, FR-1): id (`A`, `B`, `C`, ...), summary (one sentence), bundleDiffLines (integer per feature PR), installImpact (one sentence), releaseImpact (one sentence), lessonsTrustImpact (one sentence), chosen (boolean, exactly one true).
- **TrackedBundleProblem** (FR-5): one string per tracked bundle path, empty when none is tracked.
- **ReleaseCommit** (FR-6): tree (main's tree plus the bundle in every skill), parents (the `release` head when it is not already in main's history, then the `main` commit), message (`release vX.Y.Z`).

Relations: a SkillCommandRef is checked against exactly one BundleArtifact, the fresh build. A release has one version and 10 committed BundleArtifacts with that version.

## 6. API Contracts

These are command-line and CI contracts. The work adds no network API.

| Interface                                     | Input                                                      | Success                                                                                                                                                                    | Failure                                                                                                                                                         | Status                                                   |
| --------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `node scripts/build-plugin.js`                | none                                                       | builds the bundle into every skill (git-ignored), stamps versions, writes manifests and schema; exit 0, `plugin built`                                                     | tsup error, exit 1                                                                                                                                              | changed: the copies are no longer tracked                |
| `node scripts/build-plugin.js --check`        | none                                                       | plugin consistent with a fresh build, and git tracks no bundle; exit 0, `plugin is consistent`                                                                             | exit 1, one `- <problem>` line per problem on stderr                                                                                                            | changed: builds the bundle, adds the FR-5 check          |
| `node scripts/build-plugin.js --verify-fresh` | none (a checkout of `release`)                             | the commit is a `main` commit plus only the bundle copies, and each copy equals a fresh build; exit 0, `plugin bundle is fresh`                                            | exit 1 with problems                                                                                                                                            | changed: runs in `release-verify.yml` on `release`       |
| `node scripts/publish-release.js [--publish]` | `package.json` version, `GH_TOKEN`, git identity variables | with `--publish`: commits main plus the bundle to `release`, creates the release and tag `vX.Y.Z`, writes `released=vX.Y.Z` to the step output; without it: pushes nothing | exit 1 on a commit that is not on `main` or is older than `release`'s source, a consistency problem, a push that git rejects without `--force`, or a `gh` error | new, `npm run release`; does nothing when the tag exists |
| `SENTINEL_BUNDLE` environment variable        | absolute path; unset means `dist-bundle/sentinel.mjs`      | `test/unit/skills.test.ts`, `test/unit/plugin.test.js` and `test/e2e/plugin-install.test.ts` run that bundle                                                               | the test fails with `bundle not found: <path>`                                                                                                                  | new; `test/global-setup.js` builds it when unset         |
| `release-verify.yml`                          | `workflow_dispatch`, or a push to `release`                | `release` is its `main` commit plus the bundle, built from that `src/`                                                                                                     | the job fails                                                                                                                                                   | new; `release.yml` dispatches it after each release      |

## 7. Test Strategy Matrix

| Tier        | Scope                                                                                                                                                                            | Tooling                             |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Unit        | FR-5 check: no tracked copy, a copy on disk only, 2 tracked copies named; the catalog source must be this repository's `release` branch                                          | Vitest, `test/unit/plugin.test.js`  |
| Unit        | skill command check runs against `SENTINEL_BUNDLE` or the fresh build; an unknown command fails because its help is not `Usage: sentinel <chain>` (FR-4)                         | Vitest, `test/unit/skills.test.ts`  |
| Integration | release tree and commit in a temporary git repository: bundle in every skill, index untouched, the new commit descends from the `release` head, bootstrap with one parent (FR-6) | Vitest, `test/unit/plugin.test.js`  |
| E2E         | plugin-install E2E stages the plugin as `release` holds it and runs every skill's bundle, including a real `claude plugin install`, on 3 operating systems (FR-3, FR-6, NFR-5)   | Vitest E2E, Claude Code CLI 2.1.332 |
| E2E         | first release after merge: `release` advances without a force-push, the tag is on that commit, `release-verify.yml` passes (FR-6, NFR-4)                                         | GitHub Actions                      |
| Load        | fresh-bundle build time in the `test` job, median of 5 runs, at most 60 s added (NFR-2)                                                                                          | GitHub Actions job timings          |
