# RFC: Open a fix PR when the main npm audit finds vulnerabilities

> Issue: #53 | Created: 2026-12-22 | Status: Approved

## Summary

Extend the Security workflow to propose a lockfile update when the audit on main finds high or critical vulnerabilities and npm can resolve them within the existing dependency ranges.

## Motivation

The December 21 scheduled audit found a critical vulnerability in Vite, a transitive development dependency. PR #52 cleared the audit with a lockfile update. Automating that update would give maintainers a PR to review the next time a similar advisory appears.

## Stack and architecture

No decision recorded; none needed. This uses the repository's existing GitHub Actions workflows, Node 22, and npm. The existing Release workflow provides the pattern for dispatching checks on a branch pushed with the built-in token.

## Detailed design

1. In `.github/workflows/security.yml`, capture JSON from `npm audit --audit-level=high --json` while preserving the audit step's failure outcome. A small Node helper classifies only high and critical vulnerabilities. Registry errors and successful audits produce no remediation signal. The final step in the audit job still fails the job when the audit or signature check fails.
2. On a failed audit with high or critical findings on `refs/heads/main` (push, schedule, or manual dispatch), run a separate remediation job. Confirm `main` still points at the audited commit. Use the dedicated branch `fix/npm-audit`, merging current `main` into an existing branch when necessary. Run `npm audit fix --package-lock-only --ignore-scripts` without `--force`. Require the proposed tree to pass both npm audit and signature checks and contain changes only in `package-lock.json`.
3. Push the verified update with a normal fast-forward push. Create a PR if none is open for the dedicated branch, or update the existing PR body. Include vulnerable package names and the originating workflow run link. The PR job has only contents and pull request write permissions. GitHub Actions must be allowed to create pull requests in repository settings.
4. Dispatch `ci.yml` and `security.yml` on the bot branch after the PR is created or updated, following the pattern in Release. The main-only condition prevents another remediation attempt from the bot branch. Dependency review remains a pull-request-event check. Security dispatch runs npm audit, signature verification, and CodeQL. A maintainer reviews and merges the PR.

## API changes

None.

## Data changes

None. The workflow can propose updates to the existing npm lockfile.

## Test plan

- Unit: Exercise audit outcome classification with clean, high/critical, low/moderate, audit-pass, and registry-error reports.
- Integration: Check workflow syntax and exercise the remediation against controlled lockfiles. Verify that only an audited lockfile update that passes audit and signature checks can be pushed.
- E2E: Verify the event gates and mocked PR creation/dispatch in development. Confirm the GitHub-hosted path on the next qualifying main audit. Acceptance is one PR, checks on its head, and the original audit still marked failed. A second qualifying run should reuse the PR.

## Rollout and rollback

The automation becomes active after merge. Revert the workflow change to disable it. Any existing bot PR can be closed independently.

## Risks and alternatives

npm may update multiple transitive packages to resolve one advisory. The lockfile diff and CI results give reviewers the information needed to decide whether to merge. Some advisories require a manifest change or a breaking upgrade and will still need a manual fix. Using npm's audit output directly keeps the trigger tied to the failed step and avoids treating CodeQL or signature failures as dependency update requests.

## Open questions

None.

## Approval

- [x] Design reviewed and approved by the user on 2026-12-22.
