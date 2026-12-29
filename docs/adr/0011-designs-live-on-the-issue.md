# ADR-0011: Approved UI/UX designs live on the issue

- **Status:** Accepted with the pull request for issue #55
- **Date:** 2026-12-29
- **Issue:** [#55](https://github.com/robert-nagy/sentinel/issues/55)
- **Amends:** [ADR-0007](0007-issue-intake-format.md), which assumed that GitHub takes no uploads

## Context

A PRD and an RFC can be approved without anyone trying the user journey. A design step needs a place
for its result that every later session can read. The user ruled out committing or pushing design
files. Trackers differ in what they take: `gh --attach` takes images and videos but no HTML, and
`sentinel issue attachments` cuts long text, so a prototype sent that way could not be rebuilt.

## Decision

1. **The issue holds the approved design.** Drafts stay in git-ignored state on the user's machine.
   RFCs and PRDs name the revision and link to it.
2. **sentinel packages, the agent publishes.** `sentinel design package` writes the comments and
   files; the agent posts them with its own tools (ADR-0005). Text goes in full, split over comments
   when needed.
3. **An approval names exact content.** The revision id is a hash of the files and the requirements.
   A new approval is a new revision; earlier ones stay on the issue.
4. **Published means read back.** `sentinel design restore` rebuilds the design from the issue and
   checks it by hash. Only `current` counts as published.
5. **Only named people approve.** Comments by other authors are ignored. An unattended run never
   approves; it goes on without a design and says so.

## Consequences

- A fresh session needs nothing but the issue.
- Long prototypes make long comments, collapsed in `<details>`.
- sentinel cannot prove that a person approved. The skill's STOP, the recorded words and the
  comment's author are the evidence.
- Anyone who can edit a trusted author's comments can change a design together with its hashes.
