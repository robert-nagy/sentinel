# RFC: Add collaborative UI/UX design before technical planning

> Issue: #55 | Created: 2026-12-29 | Status: Draft (unattended run, no approval stop)

## Summary

Add a `sentinel-design` skill that iterates on a clickable prototype with the user in the integrated browser, and a `sentinel design` command group that packages the approved revision for the issue tracker and rebuilds it from the issue later. The issue is the only store: no design file is committed or pushed.

## Motivation

Teams can approve a PRD and an RFC without trying the user journey, and mockups kept elsewhere leave reviewers guessing which design was approved (issue #55).

## Stack and architecture

No decision recorded; none needed. This adds one core module, one CLI module and one skill in the existing layout, with the existing dependencies.

## Detailed design

### What the existing attachment planner cannot do

`sentinel issue attachments` keeps only the first and last 80 lines of long text, and `gh --attach` takes images and videos but no HTML. A prototype published that way cannot be rebuilt by a fresh session (AC-6). Design files therefore get their own lossless packaging. The planner itself only gains `--upload-kinds`, because GitHub is no longer "no uploads at all".

### `src/core/design.ts`

- **Workspace.** `.sentinel/state/design/<issue>/`, git-ignored, holds `prototype.html`, `design.md` and preview images. Drafts go in its `drafts/` folder and are never packaged.
- **Checks before packaging.** The prototype is self-contained, the notes have every section, every `AC-n` of the issue is covered in the notes, there is at least one preview, no text has a secret pattern, sizes are within the caps, and the user's words of approval are given.
- **Revision id.** `design-<12 hex>` over the file hashes and the requirements hash. An approval therefore names exact content: any edit makes a new revision, and an old one is never overwritten.
- **Package.** Comment files with a summary, a JSON manifest and the text files in full, split into numbered parts that fit the tracker's comment limit. Images, and with full upload support the prototype, are copied under a revision-prefixed name. What fits neither way is listed as pending.
- **Restore.** Reads the issue as JSON, takes the newest manifest, reassembles and hash-checks each text file, and looks for each image. The state is `current`, `stale` (requirements changed since approval, with the criteria named), `incomplete` (with the missing files) or `none`.

Publishing is confirmed by reading the issue back through `restore`, so a partial upload cannot be reported as complete (AC-5).

### Trust

Anyone can comment on a public issue, so a stranger could post a forged "approved" design. `restore` refuses comments that carry an author unless `--author` names who may approve, and ignores all other authors.
The local tracker records no authors, so its designs need an explicit `--local`. Comments are ordered
by time where the tracker gives one, so a newer design that arrived without its manifest is reported.

### Skills

- `sentinel-design` (new): flow, two alternatives side by side, iterate, STOP for approval, package, publish, verify.
- `sentinel-intake`, `sentinel-prd`: offer it for UI work; the PRD links the approved revision.
- `sentinel-sdlc`, `sentinel-sdlc-auto`: a shared "UI/UX design" section, run before the RFC. An unattended run never approves a design: it goes on without one and says so in the RFC and the PR.
- `sentinel-review` and `sentinel-reviewer`: compare by screen and criterion, and list unverified states.

### Local tracker

`### ` lines inside fenced code currently split a local comment in two on read, which would corrupt inlined notes. Comment parsing now skips fenced code.

## API changes

- `sentinel design new <issue>`, `design package <issue> --issue-file <file> --approval <words>`, `design restore <issue> --issue-file <file> [--author <login> | --local] [--attachments <dir>]`.
- `sentinel issue attachments --upload-kinds <kinds>`.
- The RFC template gains a "UI/UX design" section.

All additive.

## Data changes

None in repositories. The manifest format on issues is versioned (`version: 1`).

## Test plan

- Unit: checks, revision ids, splitting and lossless reassembly, CRLF, forged authors, tampering, stale criteria, missing images, upload kinds, fenced headings in local comments.
- Integration: the CLI from `design new` to `design restore` through the real local tracker; skill lint tests for the new steps.
- E2E: the built CLI packages and restores a design.

## Rollout and rollback

Ships in the next minor release. Reverting removes the skill and commands; published designs stay readable on their issues.

## Risks and alternatives

- Long prototypes take several comments. Rejected alternatives: a gist or hosting service (out of scope in the issue) and compressed text (unreadable for people).
- Trackers may re-encode images, so an image is checked for presence, not by hash.
- sentinel cannot prove that a person gave the approval. The skill's STOP, the recorded words and the comment's author are the evidence.

## Open questions

None.

## Approval

- [ ] Not reviewed before implementation: this run used `sentinel-sdlc-auto`. Review it with the pull request.
