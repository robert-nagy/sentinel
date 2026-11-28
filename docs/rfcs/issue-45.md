# RFC: Fix the review findings on release-branch publishing

> Issue: #45 | Created: 2026-11-28 | Status: Approved

## Summary

Fix the 8 findings from the `sentinel-review` of PR #47: guard the release publish against
running from the wrong commit, tighten and harden `check:plugin`, test the publish flow and
`verifyFresh`, and bring the remaining docs in line with ADR-0010. The design of ADR-0010 does not
change.

## Motivation

Findings (1 medium, 7 low), each confirmed against the code:

| #   | Severity | Finding                                                                                                                                                                    |
| --- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | medium   | The publish step can ship the wrong commit: a manual run on `changeset-release/main` publishes an unmerged version, and re-running an old failed run rolls `release` back. |
| F2  | low      | `check:plugin` accepts a relative catalog source, which would install a plugin with no bundle.                                                                             |
| F3  | low      | An unsupported or missing catalog source makes `checkConsistency` throw instead of returning its problems.                                                                 |
| F4  | low      | The publish orchestration and the new `verifyFresh` behaviour have no tests.                                                                                               |
| F5  | low      | `CONTRIBUTING.md` still says skill PRs rebuild the bundle and that the E2E runs a committed bundle.                                                                        |
| F6  | low      | `docs/PLAN.md`, ADR-0008 and the PRD still describe the old behaviour.                                                                                                     |
| F7  | low      | The changeset says existing installs need no change, which is not true for Cursor.                                                                                         |
| F8  | low      | A comment in `test/unit/skills.test.ts` names `test/global-setup.ts`; the file is `.js`.                                                                                   |

Without F1, one wrong click or re-run changes what users install.

## Stack and architecture

No decision recorded; none needed. The change stays inside the existing scripts, workflow, tests
and docs. No new language, framework, layer or top-level folder.

## Detailed design

**F1: publish only a newer `main`.**

- `.github/workflows/release.yml`: the publish step also requires
  `github.ref == 'refs/heads/main'`, and the checkout uses `fetch-depth: 0` so ancestry can be
  checked.
- New `scripts/publish-lib.js` holds the flow now inline in `scripts/publish-release.js`, as
  `publishRelease(root, { build, createRelease, dryRun, log })`. The script becomes a thin
  wrapper that passes the real `buildPlugin` and `gh release create`, and writes the step output.
- Before building, `publishRelease` refuses (exit 1, nothing pushed) when:
  1. `HEAD` is not in the history of `origin/main`;
  2. `release` exists and the `main` commit it was built from is not in `HEAD`'s history. That
     commit is the release head itself when it is on `main` (the bootstrap), otherwise its last
     parent.
- Retrying after a failed `gh release create` still works: the commit is the same, so it passes.

**F2 and F3: `checkConsistency`.**

- Every plugin entry in the Claude catalog must have a `git-subdir` source with this repository's
  `url`, `ref: release` and `path: plugins/sentinel`. A relative string is reported as a problem.
- When a source cannot be read at all (missing, or another type), return the collected problems
  before deriving the other manifests.

**F4: tests.** `verifyFresh(root, { build })` takes the builder as an optional argument.

**F5, F6: docs.** Update `CONTRIBUTING.md` (test description and "Core PRs and skill PRs"),
`docs/PLAN.md` (packaging mechanics, risk table, decision Q21), `SECURITY.md` (the bundle is on
`release`), add an "amended by ADR-0010" note to ADR-0008, and correct the PRD's data model.

**F7.** The changeset and README say Claude Code, Codex and VS Code need no change, and that
Cursor users with a linked folder or a team marketplace must switch to `release`.

**F8.** Fix the file name in the comment.

**Found by review round 2.**

- `--verify-fresh` also checks that the `release` commit differs from its `main` commit only in
  the bundle copies.
- `publish-release.js` exits 2 on an unknown option, so a mistyped flag cannot publish.

**Found by review round 3.** The test setup rebuilds the bundle before every watch-mode rerun.

**Found by review round 5.** `check:plugin` rejects extra source keys such as `sha`, and a
manual run of `release-verify.yml` from `main` checks the `release` branch. Publishing is opt-in
(approved 2026-11-28): `publish-release.js` pushes nothing without `--publish`, because npm 10
swallows a flag given without `--`, so a mistyped dry-run flag would otherwise publish.

## API changes

- `scripts/publish-release.js` publishes only with `--publish` (it replaces `--dry-run`), keeps its
  output, and gains two refusals (above). `release.yml` runs `npm run release -- --publish`.
- `npm run check:plugin` now fails on any catalog source other than the `release` one.

## Data changes

None.

## Test plan

- Unit (`test/unit/plugin.test.js`): relative, unsupported and missing catalog sources are
  reported, not thrown; wrong `path` is reported; `verifyFresh` names missing and stale copies.
- Integration (new `test/unit/publish.test.js`, temporary repository with a bare `origin`, fake
  build and fake release creation): existing tag does nothing; first release after the bootstrap;
  a commit not on `main` is refused; an older commit is refused; retry after a failed release
  creation succeeds; a build that changes tracked files aborts; a run without `--publish` pushes nothing;
  release notes come from the `CHANGELOG.md` section.
- E2E: the existing plugin-install and CLI suites still pass; `publish-release.js` without `--publish`
  reports that v0.6.0 is already released.

## Rollout and rollback

Ships in PR #47. The two manual steps before merging stay the same: create `release` at the newest
release tag and add its ruleset. Rollback is reverting the commits.

## Risks and alternatives

- If `main`'s history is ever rewritten, the second check refuses until someone fixes `release`
  by hand. That is intended.
- Rejected: refusing any version not greater than the one on `release` (the reviewer's
  suggestion). It would block the retry after a failed `gh release create`, and the ancestry check
  already prevents rollbacks without parsing versions.
- The real push and `gh release create` are still only exercised by the first release.

## Open questions

None.

## Approval

- [x] Design reviewed and approved (2026-11-28). Implementation does not start until this is checked.
