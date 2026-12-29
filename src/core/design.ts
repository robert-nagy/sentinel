import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  IMAGE_MAX_BYTES,
  OTHER_MAX_BYTES,
  bodySections,
  fenceFor,
  fencedLines,
  findSecrets,
  type AttachmentKind,
} from './issue-format.js';

/**
 * Approved UI/UX designs live on the issue, never in the repository (ADR-0011). This module
 * checks a design, packages it as comments and uploads, and rebuilds it from the issue. It
 * never reaches a tracker: the agent posts and reads with its own tools (ADR-0005).
 */

export class DesignError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DesignError';
  }
}

export const PROTOTYPE_FILE = 'prototype.html';
export const NOTES_FILE = 'design.md';
const PREVIEW_NAME = /^[a-z0-9][a-z0-9_-]{0,63}\.(?:png|jpe?g|gif|webp)$/i;

/** GitHub allows 65 536 characters in a comment; leave some room. */
export const DEFAULT_MAX_COMMENT = 60_000;
export const MIN_MAX_COMMENT = 4_000;
/** A text file that needs more comments than this is left for the user to upload. */
export const MAX_PARTS = 8;
/** Room for the marker, `<details>` and fence lines around one part. */
const PART_OVERHEAD = 400;

/** Sections the design notes must have (issue #55, AC-4). */
export const NOTES_SECTIONS = [
  { heading: 'Flow', hint: 'The main user journey, screen by screen.' },
  { heading: 'Decisions', hint: 'The direction chosen, the alternative rejected, and why.' },
  {
    heading: 'Acceptance criteria',
    hint: 'One line per AC-n of the issue: the screen and state that covers it, or why it has no visual part.',
  },
  { heading: 'Responsive layouts', hint: 'What changes on desktop, tablet and mobile.' },
  {
    heading: 'Keyboard and accessibility',
    hint: 'Focus order, keys, labels, contrast and announcements.',
  },
  { heading: 'Screen states', hint: 'Loading, empty, error and success, per screen.' },
] as const;

export const NOTES_TEMPLATE = `# Design notes\n\n${NOTES_SECTIONS.map(
  (s) => `## ${s.heading}\n\nTODO: ${s.hint}\n`,
).join('\n')}`;

export function isPreviewName(name: string): boolean {
  return PREVIEW_NAME.test(name);
}

// ---------------------------------------------------------------------------------------------
// Hashes

function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Trackers may change line endings and trailing blank lines; neither changes the content. */
export function normalizeText(text: string): string {
  return `${text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n+$/, '')}\n`;
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

export interface Requirements {
  /** Hash of the issue text that a design answers to. */
  readonly body: string;
  /** `AC-n` → hash of that criterion. */
  readonly criteria: Readonly<Record<string, string>>;
}

/** Sections whose edits do not change what was asked for. */
const NOT_REQUIREMENTS = new Set(['attachments', 'context']);

/** What the issue asks for, as hashes. Ticking a criterion's checkbox is not a change. */
export function requirementsOf(issueBody: string): Requirements {
  const unticked = issueBody.replace(/\r\n?/g, '\n').replace(/\[[xX]\]/g, '[ ]');
  // GitHub issue forms render each field as a `###` heading.
  const lines = unticked.split('\n');
  const kinds = fencedLines(lines);
  const headed = lines.some((line, i) => kinds[i] === 'prose' && line.startsWith('## '))
    ? unticked
    : lines
        .map((line, i) => (kinds[i] === 'prose' ? line.replace(/^### /, '## ') : line))
        .join('\n');
  const sections = bodySections(headed).filter(
    (s) => !NOT_REQUIREMENTS.has(s.heading.toLowerCase()),
  );
  const text = sections.map((s) => `${s.heading}\n${s.text}`).join('\n');
  const criteria: Record<string, string> = {};
  const list = sections.find((s) => s.heading.toLowerCase() === 'acceptance criteria')?.text ?? '';
  // parts = [preamble, id1, text1, id2, text2, …]
  const parts = list.split(/^[ \t]*(?:[-*+][ \t]+)?(?:\[[ xX]\][ \t]*)?\**(AC-\d+)\**:/m);
  for (let i = 1; i < parts.length; i += 2) {
    criteria[parts[i] ?? ''] = sha256(collapse(parts[i + 1] ?? ''));
  }
  return { body: sha256(collapse(text)), criteria };
}

/** What changed between the approved requirements and the issue now; empty when nothing did. */
export function requirementChanges(approved: Requirements, now: Requirements): string[] {
  const changes: string[] = [];
  const ids = [...new Set([...Object.keys(approved.criteria), ...Object.keys(now.criteria)])];
  for (const id of ids) {
    const before = approved.criteria[id];
    const after = now.criteria[id];
    if (before === after) continue;
    changes.push(
      `${id} ${before === undefined ? 'was added' : after === undefined ? 'was removed' : 'changed'}`,
    );
  }
  if (changes.length === 0 && approved.body !== now.body) {
    changes.push('the issue text outside the acceptance criteria changed');
  }
  return changes;
}

// ---------------------------------------------------------------------------------------------
// Manifest

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const manifestSchema = z.object({
  version: z.literal(1),
  revision: z.string().regex(/^design-[0-9a-f]{12}$/),
  issue: z.string(),
  approvedAt: z.iso.datetime(),
  approval: z.string().min(1),
  requirements: z.object({
    body: hash,
    criteria: z.record(z.string().regex(/^AC-\d+$/), hash),
  }),
  files: z
    .array(
      z.object({
        name: z
          .string()
          .refine((n) => n === PROTOTYPE_FILE || n === NOTES_FILE || isPreviewName(n)),
        sha256: hash,
      }),
    )
    .min(1),
});

/** Published with the design: what was approved, when, and against which requirements. */
export type DesignManifest = z.infer<typeof manifestSchema>;

/** The id covers the files and the requirements, so an approval names exact content. */
function revisionId(files: DesignManifest['files'], requirements: Requirements): string {
  const entries = files.map((f) => `${f.name}:${f.sha256}`).sort();
  return `design-${sha256([requirements.body, ...entries].join('\n')).slice(0, 12)}`;
}

const stemOf = (name: string): string => name.replace(/\.[^.]+$/, '');

/** Revision-prefixed, so revisions never collide or overwrite each other on the issue. */
const publishedName = (revision: string, name: string): string => `${revision}-${name}`;

// ---------------------------------------------------------------------------------------------
// Package

export interface DesignFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export interface PackageInput {
  readonly issue: string;
  readonly issueBody: string;
  /** The user's own words approving this revision. */
  readonly approval: string;
  readonly files: readonly DesignFile[];
  /** `true` when the tracker stores any file; otherwise the kinds it takes. */
  readonly uploads: boolean | readonly AttachmentKind[];
  readonly now: Date;
  readonly maxComment?: number | undefined;
}

export interface DesignPackage {
  readonly ok: true;
  readonly revision: string;
  /** Comment bodies, to post in this order. */
  readonly comments: readonly string[];
  /** Files the agent uploads, under their published name. */
  readonly uploads: readonly { readonly name: string; readonly publishedName: string }[];
  /** Files the tracker cannot take from the agent: the user uploads them. */
  readonly pending: readonly {
    readonly name: string;
    readonly publishedName: string;
    readonly reason: string;
  }[];
}

export interface DesignProblems {
  readonly ok: false;
  readonly problems: readonly string[];
}

/** Kept in the page, or built by a script (`${src}`, `' + src + '`), which nobody can check here. */
const SELF_CONTAINED = /^(?:data:|#|about:|\$\{|['"`]?\s*\+)/i;

/** References that would be lost when the page is rebuilt from the issue. */
function externalReferences(html: string): string[] {
  const found = new Set<string>();
  const add = (raw: string | undefined) => {
    const value = raw?.trim() ?? '';
    if (value !== '' && !SELF_CONTAINED.test(value)) found.add(value);
  };
  const tags =
    /<(?:script|link|img|iframe|source|video|audio|embed|object|image|use)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  for (const [tag] of html.matchAll(tags)) {
    const attributes =
      /\s(src|href|xlink:href|data|poster|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
    for (const match of tag.matchAll(attributes)) {
      const value = match[2] ?? match[3] ?? match[4] ?? '';
      // Candidates are separated by a comma and a space; a data URI has a comma without one.
      if (match[1]?.toLowerCase() === 'srcset') value.split(/,\s+/).forEach(add);
      else add(value);
    }
  }
  // Odd entries are the text of <script> elements; the rest is markup and styles.
  html.split(/<\/?script\b[^>]*>/i).forEach((text, i) => {
    if (i % 2 === 1) {
      const statements =
        /(?:^|[;{}\n])\s*(?:import\s*|(?:import|export)\b[^"'`;()]{0,500}?\bfrom\s*)["']([^"'\n]+)["']/g;
      for (const m of text.matchAll(statements)) add(m[1]);
      for (const m of text.matchAll(/\bimport\(\s*["']([^"'\n]+)["']/g)) add(m[1]);
      return;
    }
    for (const m of text.matchAll(/\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))/gi)) {
      add(m[1] ?? m[2] ?? m[3]);
    }
    for (const m of text.matchAll(/@import\s+["']([^"']+)["']/gi)) add(m[1]);
  });
  return [...found];
}

function notesProblems(notes: string, requirements: Requirements): string[] {
  const problems: string[] = [];
  const sections = bodySections(notes);
  for (const { heading } of NOTES_SECTIONS) {
    const text = sections.find((s) => s.heading.toLowerCase() === heading.toLowerCase())?.text;
    if (text === undefined || text.trim() === '') {
      problems.push(`${NOTES_FILE}: fill in "## ${heading}"`);
    } else if (/\bTODO\b/.test(text)) {
      problems.push(`${NOTES_FILE}: "## ${heading}" still has a TODO`);
    }
  }
  const covered =
    sections.find((s) => s.heading.toLowerCase() === 'acceptance criteria')?.text ?? '';
  for (const id of Object.keys(requirements.criteria)) {
    if (!new RegExp(`\\b${id}\\b`).test(covered)) {
      problems.push(
        `${NOTES_FILE}: "## Acceptance criteria" does not mention ${id}; name the screen that covers it, or why it has no visual part`,
      );
    }
  }
  return problems;
}

/** Splits without loss, at a line end where there is one, never inside a surrogate pair. */
function splitText(text: string, size: number): string[] {
  const parts: string[] = [];
  let from = 0;
  while (text.length - from > size) {
    const newline = text.lastIndexOf('\n', from + size - 1);
    // A line end early in the part is not worth it: a long line after it would add a part.
    let end = newline > from + size / 2 ? newline + 1 : from + size;
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    parts.push(text.slice(from, end));
    from = end;
  }
  parts.push(text.slice(from));
  return parts;
}

const marker = (revision: string, name: string, part: number, total: number): string =>
  `\`sentinel-design ${revision} ${name} part ${String(part)} of ${String(total)}\``;

function renderPart(
  revision: string,
  name: string,
  text: string,
  part: number,
  total: number,
): string {
  const fence = fenceFor(text);
  const language = name.endsWith('.html') ? 'html' : name.endsWith('.md') ? 'markdown' : 'json';
  return [
    marker(revision, name, part, total),
    '',
    `<details><summary>${name}${total === 1 ? '' : ` (${String(part)}/${String(total)})`}</summary>`,
    '',
    `${fence}${language}`,
    text,
    fence,
    '',
    '</details>',
  ].join('\n');
}

const MANIFEST_NAME = 'manifest.json';

/** Checks an approved design and lays it out for the tracker. */
export function packageDesign(input: PackageInput): DesignPackage | DesignProblems {
  const maxComment = input.maxComment ?? DEFAULT_MAX_COMMENT;
  if (!Number.isInteger(maxComment) || maxComment < MIN_MAX_COMMENT) {
    throw new DesignError(
      `the comment limit must be a whole number of at least ${String(MIN_MAX_COMMENT)}`,
    );
  }
  const requirements = requirementsOf(input.issueBody);
  const problems: string[] = [];
  const approval = collapse(input.approval);
  if (approval === '') {
    problems.push('a design is published only after the user approved it: pass their words');
  }
  if (findSecrets(approval).length > 0) problems.push('the approval text looks like a secret');

  const texts = new Map<string, string>();
  for (const file of input.files) {
    const cap = isPreviewName(file.name) ? IMAGE_MAX_BYTES : OTHER_MAX_BYTES;
    if (file.bytes.length === 0) problems.push(`${file.name} is empty`);
    if (file.bytes.length > cap) {
      problems.push(`${file.name} is over the ${String(cap / (1024 * 1024))} MB limit`);
    } else if (!isPreviewName(file.name)) {
      const text = normalizeText(new TextDecoder('utf-8').decode(file.bytes));
      texts.set(file.name, text);
      for (const secret of findSecrets(text)) {
        problems.push(
          `${file.name}: line ${String(secret.line)} looks like a ${secret.pattern}; remove it`,
        );
      }
    }
  }
  const has = (name: string) => input.files.some((f) => f.name === name);
  if (!has(PROTOTYPE_FILE)) problems.push(`${PROTOTYPE_FILE} is missing`);
  if (!has(NOTES_FILE)) problems.push(`${NOTES_FILE} is missing`);
  const previews = input.files.filter((f) => isPreviewName(f.name));
  if (previews.length === 0) {
    problems.push('add at least one preview image, for example desktop.png and mobile.png');
  }
  const stems = previews.map((f) => stemOf(f.name).toLowerCase());
  if (new Set(stems).size < stems.length) {
    problems.push('give each preview image its own name, not only another extension');
  }
  for (const reference of externalReferences(texts.get(PROTOTYPE_FILE) ?? '')) {
    problems.push(
      `${PROTOTYPE_FILE} loads ${reference.slice(0, 120)}; inline it, so the page works on its own`,
    );
  }
  const notes = texts.get(NOTES_FILE);
  if (notes !== undefined) problems.push(...notesProblems(notes, requirements));
  if (problems.length > 0) return { ok: false, problems };

  const files = input.files.map((f) => ({
    name: f.name,
    sha256: sha256(texts.get(f.name) ?? f.bytes),
  }));
  const revision = revisionId(files, requirements);
  const takes = (kind: AttachmentKind) =>
    typeof input.uploads === 'boolean' ? input.uploads : input.uploads.includes(kind);

  const uploads: { name: string; publishedName: string }[] = [];
  const pending: { name: string; publishedName: string; reason: string }[] = [];
  const blocks: string[] = [];
  const rows: string[] = [];
  const place = (name: string, how: string) => rows.push(`| \`${name}\` | ${how} |`);

  // The notes are always inline, so people can read them on the issue.
  for (const name of [NOTES_FILE, PROTOTYPE_FILE]) {
    const target = publishedName(revision, name);
    if (name === PROTOTYPE_FILE && takes('text')) {
      uploads.push({ name, publishedName: target });
      place(name, `file \`${target}\` on this issue`);
      continue;
    }
    const parts = splitText(texts.get(name) ?? '', maxComment - PART_OVERHEAD);
    if (parts.length > MAX_PARTS) {
      pending.push({
        name,
        publishedName: target,
        reason: `too long to inline (${String(parts.length)} comments); upload it in a new comment, zipped if the tracker refuses the file type`,
      });
      place(name, `pending upload as \`${target}\``);
      continue;
    }
    parts.forEach((text, i) => blocks.push(renderPart(revision, name, text, i + 1, parts.length)));
    place(
      name,
      `inline, ${parts.length === 1 ? 'complete' : `in ${String(parts.length)} parts`}; save it as a file to open it`,
    );
  }
  const images: string[] = [];
  for (const { name } of previews) {
    const target = publishedName(revision, name);
    if (takes('image')) {
      uploads.push({ name, publishedName: target });
      place(name, `file \`${target}\` on this issue`);
      // A tracker that takes only images embeds them in the comment and rewrites the path.
      if (!takes('text')) images.push(`![${target}](./${target})`, '');
    } else {
      pending.push({
        name,
        publishedName: target,
        reason:
          'the tracker cannot take images from the agent; drag it into a new comment, not the description',
      });
      place(name, `pending upload as \`${target}\``);
    }
  }

  const manifest: DesignManifest = {
    version: 1,
    revision,
    issue: input.issue,
    approvedAt: input.now.toISOString(),
    approval,
    requirements: { body: requirements.body, criteria: { ...requirements.criteria } },
    files,
  };
  const criteria = Object.keys(requirements.criteria);
  const summary = [
    `## Approved UI/UX design \`${revision}\``,
    '',
    // In a code span, so the user's words cannot mention people or render as markup.
    `Approved by the user on ${manifest.approvedAt.slice(0, 10)}: \`${approval.replace(/`/g, "'").slice(0, 300)}\``,
    ...(criteria.length === 0 ? [] : ['', `Covers ${criteria.join(', ')}.`]),
    '',
    '| File | Where |',
    '| ---- | ----- |',
    ...rows,
    '',
    ...images,
  ].join('\n');
  const head = `${summary}\n${renderPart(revision, MANIFEST_NAME, JSON.stringify(manifest, null, 2), 1, 1)}`;
  if (head.length > maxComment) {
    throw new DesignError(
      'the design summary does not fit in one comment: use fewer preview images or a shorter approval',
    );
  }

  // The manifest goes first: a package that is only partly posted then reads as incomplete.
  const comments = [head];
  for (const block of blocks) {
    const last = comments.at(-1) ?? '';
    if (last.length + block.length + 2 <= maxComment) {
      comments[comments.length - 1] = `${last}\n\n${block}`;
    } else {
      comments.push(block);
    }
  }
  return { ok: true, revision, comments, uploads, pending };
}

// ---------------------------------------------------------------------------------------------
// Restore

export interface IssueComment {
  readonly body: string;
  /** When it was posted, as the tracker writes it. */
  readonly at?: string | undefined;
  readonly author?: string | undefined;
}

export interface IssueSnapshot {
  readonly body: string;
  readonly comments: readonly IssueComment[];
}

const authorSchema = z
  .union([
    z.string(),
    z
      .looseObject({
        login: z.string().optional(),
        username: z.string().optional(),
        displayName: z.string().optional(),
        name: z.string().optional(),
      })
      .transform((a) => a.login ?? a.username ?? a.displayName ?? a.name ?? 'unknown'),
  ])
  .nullish()
  // A tracker that names authors but not this one (a deleted account) gives null: not trusted.
  .transform((a) => (a === null ? 'unknown' : a));
const time = z.string().nullish().catch(undefined);
const snapshotSchema = z.object({
  body: z.string().nullish(),
  comments: z.array(
    z.union([
      z.string().transform((body): IssueComment => ({ body })),
      z
        .looseObject({
          body: z.string(),
          author: authorSchema,
          user: authorSchema,
          createdAt: time,
          created_at: time,
          created: time,
          createdDate: time,
          at: time,
        })
        .transform((c): IssueComment => ({
          body: c.body,
          author: c.author ?? c.user,
          at: c.createdAt ?? c.created_at ?? c.created ?? c.createdDate ?? c.at ?? undefined,
        })),
    ]),
  ),
});

/** Reads an issue saved as JSON: `{"body": "…", "comments": [{"author": "…", "body": "…"}]}`. */
export function parseIssueSnapshot(text: string, source: string): IssueSnapshot {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new DesignError(`${source} is not valid JSON`);
  }
  const parsed = snapshotSchema.safeParse(json);
  if (!parsed.success) {
    throw new DesignError(
      `${source} must be {"body": "…", "comments": [{"author": "…", "body": "…"}]}, with every comment of the issue, oldest first or each with its "createdAt"`,
    );
  }
  // Oldest first, whatever order the tool used; without times, the order given stands.
  const timed = parsed.data.comments.map((c) => ({ ...c, time: Date.parse(c.at ?? '') }));
  if (timed.every((c) => !Number.isNaN(c.time))) timed.sort((a, b) => a.time - b.time);
  return {
    body: parsed.data.body ?? '',
    comments: timed.map((c) => ({ body: c.body, author: c.author })),
  };
}

interface Part {
  readonly revision: string;
  readonly name: string;
  readonly part: number;
  readonly total: number;
  readonly text: string;
}

const MARKER =
  /^\W*sentinel-design (design-[0-9a-f]{12}) ([A-Za-z0-9._-]+) part (\d{1,3}) of (\d{1,3})\W*$/;

/** The marked fenced blocks of a comment. A marker inside a fence is content, not a marker. */
function readParts(comment: string): Part[] {
  const lines = comment.replace(/\r\n?/g, '\n').split('\n');
  const kinds = fencedLines(lines);
  const parts: Part[] = [];
  let open: Omit<Part, 'text'> | undefined;
  let content: string[] | undefined;
  lines.forEach((line, i) => {
    if (kinds[i] === 'prose') {
      const m = MARKER.exec(line);
      if (m) {
        open = {
          revision: m[1] ?? '',
          name: m[2] ?? '',
          part: Number(m[3]),
          total: Number(m[4]),
        };
      }
    } else if (kinds[i] === 'code') {
      content?.push(line);
    } else if (content === undefined) {
      content = [];
    } else {
      if (open !== undefined) parts.push({ ...open, text: content.join('\n') });
      open = undefined;
      content = undefined;
    }
  });
  return parts;
}

/** Reassembles a file; when it was posted more than once, any complete copy that matches wins. */
function assemble(parts: readonly Part[], expected: string): string | undefined {
  for (const total of new Set(parts.map((p) => p.total))) {
    const group = parts.filter((p) => p.total === total);
    // Copies of one part may differ, for example when a post was cut off: take each in turn.
    const copies = Array.from({ length: total }, (_, i) => [
      ...new Set(group.filter((p) => p.part === i + 1).map((p) => p.text)),
    ]);
    if (copies.some((c) => c.length === 0)) continue;
    const attempts = Math.max(...copies.map((c) => c.length));
    for (let n = 1; n <= attempts; n++) {
      const text = normalizeText(copies.map((c) => c[Math.max(0, c.length - n)] ?? '').join(''));
      if (sha256(text) === expected) return text;
    }
  }
  return undefined;
}

function imageUrl(comments: readonly string[], published: string): string | undefined {
  // Trackers name a dragged-in image with or without its extension. Match the whole name:
  // `error` must not be found in `error-mobile`.
  const names = [published, stemOf(published)];
  for (const body of comments) {
    for (const m of body.matchAll(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)[^)]*\)/g)) {
      if (names.includes(m[1]?.trim() ?? '')) return m[2];
    }
    for (const [tag] of body.matchAll(/<img\b[^>]*>/gi)) {
      const url = /\ssrc="(https?:\/\/[^"]+)"/i.exec(tag)?.[1];
      const alt = /\salt="([^"]*)"/i.exec(tag)?.[1]?.trim() ?? '';
      if (url !== undefined && names.includes(alt)) return url;
    }
  }
  return undefined;
}

export interface RestoreInput {
  readonly snapshot: IssueSnapshot;
  /** Who may approve designs. Required as soon as the comments name their authors. */
  readonly authors?: readonly string[] | undefined;
  /** The local tracker records no authors: accept design comments without one. */
  readonly anonymous?: boolean | undefined;
  /** Attachments downloaded from the issue, by file name. */
  readonly attachments?: ReadonlyMap<string, Uint8Array> | undefined;
}

export type DesignState = 'none' | 'incomplete' | 'stale' | 'current';

export interface RestoredDesign {
  readonly state: DesignState;
  readonly revision?: string | undefined;
  readonly approvedAt?: string | undefined;
  readonly approval?: string | undefined;
  /** Verified text files, in full. */
  readonly texts: ReadonlyMap<string, string>;
  readonly images: readonly {
    readonly name: string;
    readonly url?: string | undefined;
    /** Name of the downloaded attachment. */
    readonly attachment?: string | undefined;
  }[];
  /** What the issue does not hold, or holds altered. */
  readonly missing: readonly string[];
  /** How the requirements changed since the approval. */
  readonly changes: readonly string[];
  /** Older approved revisions still on the issue, newest first. */
  readonly earlier: readonly string[];
  /** Authors of design comments that were left out because they may not approve. */
  readonly ignoredAuthors: readonly string[];
}

/** Rebuilds the newest approved design from the issue and checks it. */
export function restoreDesign(input: RestoreInput): RestoredDesign {
  const trusted = input.authors?.map((a) => a.replace(/^@/, '').toLowerCase());
  const comments = input.snapshot.comments.map((c) => ({ ...c, parts: readParts(c.body) }));
  const named = comments.filter((c) => c.parts.length > 0 && c.author !== undefined);
  if (trusted === undefined && named.length > 0) {
    const who = [...new Set(named.map((c) => c.author))].join(', ');
    throw new DesignError(
      `anyone who can comment could post a design: pass --author for each person who may approve one here (design comments are by ${who})`,
    );
  }
  if (
    input.anonymous !== true &&
    comments.some((c) => c.parts.length > 0 && c.author === undefined)
  ) {
    throw new DesignError(
      'a design comment has no author, so nobody can tell who approved it: save each comment with its "author" (or pass --local for the local tracker, which records none)',
    );
  }
  const accepted = comments.filter(
    (c) =>
      trusted === undefined || (c.author !== undefined && trusted.includes(c.author.toLowerCase())),
  );
  const ignoredAuthors = [
    ...new Set(named.filter((c) => !accepted.includes(c)).map((c) => c.author ?? '')),
  ];
  const parts = accepted.flatMap((c) => c.parts);

  const manifests = parts
    .filter((p) => p.name === MANIFEST_NAME)
    .flatMap((p) => {
      let json: unknown;
      try {
        json = JSON.parse(p.text);
      } catch {
        return [];
      }
      const parsed = manifestSchema.safeParse(json);
      if (!parsed.success || parsed.data.revision !== p.revision) return [];
      return revisionId(parsed.data.files, parsed.data.requirements) === p.revision
        ? [parsed.data]
        : [];
    })
    .sort((a, b) => Date.parse(b.approvedAt) - Date.parse(a.approvedAt));
  // Design comments without a readable manifest: say so, rather than "there is no design".
  const orphans = [...new Set(parts.map((p) => p.revision))].filter(
    (r) => !manifests.some((m) => m.revision === r),
  );
  const manifest = manifests[0];
  if (manifest === undefined) {
    return {
      state: orphans.length > 0 ? 'incomplete' : 'none',
      revision: orphans[0],
      texts: new Map(),
      images: [],
      missing: orphans.map((r) => `${r}: its manifest is missing or was altered`),
      changes: [],
      earlier: [],
      ignoredAuthors,
    };
  }

  const { revision } = manifest;
  // Parts posted after this design, without a manifest: a newer revision that did not arrive whole.
  const at = parts.findLastIndex((p) => p.revision === revision && p.name === MANIFEST_NAME);
  const newer = orphans.filter((r) => parts.findLastIndex((p) => p.revision === r) > at);
  const texts = new Map<string, string>();
  const images: { name: string; url?: string | undefined; attachment?: string | undefined }[] = [];
  const missing = newer.map(
    (r) => `${r}: a newer design, but its manifest is missing or was altered`,
  );
  for (const file of manifest.files) {
    const target = publishedName(revision, file.name);
    const attachment = input.attachments?.get(target);
    if (isPreviewName(file.name)) {
      const url = imageUrl(
        accepted.map((c) => c.body),
        target,
      );
      if (attachment !== undefined && attachment.length > 0) {
        images.push({ name: file.name, url, attachment: target });
      } else if (url !== undefined) images.push({ name: file.name, url });
      else missing.push(`${file.name}: no image named ${target} was found`);
      continue;
    }
    const attached =
      attachment === undefined
        ? undefined
        : normalizeText(new TextDecoder('utf-8').decode(attachment));
    const own = parts.filter((p) => p.revision === revision && p.name === file.name);
    const text =
      attached !== undefined && sha256(attached) === file.sha256
        ? attached
        : assemble(own, file.sha256);
    if (text !== undefined) texts.set(file.name, text);
    else {
      missing.push(
        own.length > 0 || attached !== undefined
          ? `${file.name}: parts are missing or the text was altered`
          : `${file.name}: not inline, and no downloaded attachment is named ${target}`,
      );
    }
  }
  const changes = requirementChanges(manifest.requirements, requirementsOf(input.snapshot.body));
  return {
    state: missing.length > 0 ? 'incomplete' : changes.length > 0 ? 'stale' : 'current',
    revision,
    approvedAt: manifest.approvedAt,
    approval: manifest.approval,
    texts,
    images,
    missing,
    changes,
    earlier: [...new Set(manifests.map((m) => m.revision))].filter((r) => r !== revision),
    ignoredAuthors,
  };
}
