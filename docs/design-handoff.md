# UI/UX designs on the issue

`sentinel-design` works out a design with the user and publishes the approved revision to the issue
([ADR-0011](adr/0011-designs-live-on-the-issue.md)). No design file goes into the repository.

## Workspace

`sentinel design new <issue>` creates `.sentinel/state/design/<issue>/`, which git ignores:

| File                                      | Content                                                         |
| ----------------------------------------- | --------------------------------------------------------------- |
| `prototype.html`                          | the clickable prototype, self-contained                         |
| `design.md`                               | the notes, from a template                                      |
| `desktop.png`, `mobile.png`, `error.png`… | at least one preview (`png`, `jpg`, `gif` or `webp`)            |
| `drafts/`                                 | comparisons and other drafts; never packaged                    |
| `publish/<revision>/`                     | written by `design package`: what to post and upload            |
| `approved/<revision>/`                    | written by `design restore`: the text files read from the issue |

## Package

`sentinel design package <issue> --issue-file <file> --approval '<words>'` exits 2 until:

- the user's words of approval are given;
- the prototype loads nothing from elsewhere;
- the notes have every section, without a TODO, and mention every `AC-n` of the issue;
- there is a preview, no text looks like a secret, and files are within the size caps.

The revision id is a hash of the files and of what the issue asks for, so any change gives a new id.

| Tracker takes                                               | Notes  | Prototype       | Previews       |
| ----------------------------------------------------------- | ------ | --------------- | -------------- |
| any file (`--tracker-uploads`)                              | inline | uploaded        | uploaded       |
| images only (`--upload-kinds image`: GitHub, `gh --attach`) | inline | inline, in full | uploaded       |
| nothing                                                     | inline | inline, in full | pending upload |

Inline text is split into numbered parts that fit the comment limit (`--max-comment`, 60,000
characters by default). A file that needs more than 8 comments is left as a pending upload. The user adds pending
files in a new comment, under the exact name given.

## Restore

`sentinel design restore <issue> --issue-file <file> --author <login>` reads the issue as JSON,
`{"body": "…", "comments": [{"author": "…", "body": "…"}]}`, and checks the newest approved revision. Comments are
sorted by `createdAt`, `created_at`, `created`, `createdDate` or `at` when all have one; otherwise list them oldest first:

| State        | Exit | Meaning                                                             |
| ------------ | ---- | ------------------------------------------------------------------- |
| `current`    | 0    | every file is there, and the requirements are the ones approved     |
| `stale`      | 2    | complete, but the issue changed since; `changes` names the criteria |
| `incomplete` | 2    | a file is missing or altered; `missing` names it                    |
| `none`       | 2    | no approved design                                                  |

- **Authors.** Anyone may be able to comment, so `--author` names who may approve. It is required as
  soon as design comments name an author. Comments by others are ignored and reported. The local
  tracker records no authors: pass `--local` instead. Without it, a design comment that has no author
  is an error.
- **Attachments.** Files stored by the tracker are checked with `--attachments <dir>`, a folder with
  the downloads under their published names; unzip any `.zip` first.
- **Images** are checked for presence only, because trackers may re-encode them. Text is checked by hash.
- Ticking a criterion, or editing Context or Attachments, does not make a design stale.
