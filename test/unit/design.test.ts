import { describe, expect, it } from 'vitest';
import {
  DesignError,
  MAX_PARTS,
  NOTES_SECTIONS,
  NOTES_TEMPLATE,
  packageDesign,
  parseIssueSnapshot,
  requirementChanges,
  requirementsOf,
  restoreDesign,
  type DesignPackage,
  type IssueComment,
  type PackageInput,
} from '../../src/core/design.js';

const bytes = (text: string) => new TextEncoder().encode(text);
const issueBody = `## Problem

Exports are slow.

## Acceptance criteria

- [ ] AC-1: Given a list, when I export, then a file downloads.
- [ ] AC-2: Given an error, when I export, then a message shows.

## Context

- src/export.ts
`;
const notes = NOTES_SECTIONS.map(
  (s) =>
    `## ${s.heading}\n\n${s.heading === 'Acceptance criteria' ? '- AC-1: list screen\n- AC-2: error state' : 'Described.\n\n```\n### not a heading\n```'}\n`,
).join('\n');
const html = '<!doctype html>\n<title>Export</title>\n<button>Export</button>\n';

const input = (over: Partial<PackageInput> = {}): PackageInput => ({
  issue: '7',
  issueBody,
  approval: 'Yes, publish this one',
  files: [
    { name: 'design.md', bytes: bytes(notes) },
    { name: 'desktop.png', bytes: new Uint8Array([137, 80, 0]) },
    { name: 'prototype.html', bytes: bytes(html) },
  ],
  uploads: ['image'],
  now: new Date('2026-12-29T10:00:00Z'),
  ...over,
});
const withFile = (name: string, content: string) =>
  input({
    files: [...input().files.filter((f) => f.name !== name), { name, bytes: bytes(content) }],
  });
function packaged(over: Partial<PackageInput> = {}): DesignPackage {
  const result = packageDesign(input(over));
  if (!result.ok) throw new Error(result.problems.join('; '));
  return result;
}
const problemsOf = (i: PackageInput) => {
  const result = packageDesign(i);
  return result.ok ? [] : result.problems;
};
/** What GitHub does to an attached image: the local path becomes a URL. */
const posted = (p: DesignPackage, author = 'robert'): IssueComment[] =>
  p.comments.map((body) => ({
    author,
    body: body.replace(/\]\(\.\/([^)]+)\)/g, '](https://example.com/assets/1)'),
  }));
const restore = (comments: readonly IssueComment[], body = issueBody) =>
  restoreDesign({ snapshot: { body, comments }, authors: ['Robert'] });

describe('packageDesign checks', () => {
  it('needs the approval, both files, a preview and finished notes', () => {
    expect(problemsOf(input({ approval: '  ' })).join()).toContain('approved');
    const none = problemsOf(input({ files: [] })).join('\n');
    expect(none).toContain('prototype.html is missing');
    expect(none).toContain('design.md is missing');
    expect(none).toContain('preview image');
    expect(problemsOf(withFile('design.md', NOTES_TEMPLATE))).toContain(
      'design.md: "## Flow" still has a TODO',
    );
    expect(problemsOf(withFile('design.md', notes.replace('## Flow', '## Other')))).toContain(
      'design.md: fill in "## Flow"',
    );
  });

  it('needs every acceptance criterion in the notes', () => {
    const problems = problemsOf(withFile('design.md', notes.replace('- AC-2: error state', '')));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('does not mention AC-2');
  });

  it('reads the criteria of an issue filed with the GitHub forms', () => {
    const form = issueBody.replace(/^## /gm, '### ');
    expect(requirementsOf(form)).toEqual(requirementsOf(issueBody));
    const snippet = `${form}\n~~~sh\n## a comment\n~~~\n`;
    expect(requirementsOf(snippet)).toEqual(requirementsOf(issueBody));
  });

  it('refuses a prototype that loads other files', () => {
    const page = `<script src="app.js"></script><link href='https://cdn.example/x.css'>
      <style>a{background:url(//cdn.example/a.png)}</style>
      <a href="https://example.com">fine</a><img src="data:image/png;base64,AA"><use href="#i">`;
    const problems = problemsOf(withFile('prototype.html', page));
    expect(problems).toHaveLength(3);
    expect(problems.join()).toMatch(/app\.js.*x\.css.*a\.png/);
    for (const [content, name] of [
      ['<style>a{background:url(hero.png)}</style>', 'hero.png'],
      ['<style>@import "theme.css";</style>', 'theme.css'],
      ['<style>@import url(other.css);</style>', 'other.css'],
      ['<img srcset="data:image/png;base64,AA 1x, big.png 2x">', 'big.png'],
      ['<script type="module">import { a } from "./app.js";</script>', './app.js'],
      ['<script>await import("./lazy.js")</script>', './lazy.js'],
    ] as const) {
      const [problem, ...rest] = problemsOf(withFile('prototype.html', content));
      expect(problem, content).toContain(`loads ${name}`);
      expect(rest).toEqual([]);
    }
    const own = `<style>a{fill:url(#g);src:url("data:font/woff2;base64,AA")}</style>
      <script>const url = (p) => p; url('x'); const t = 'imported from "here"';</script>`;
    expect(problemsOf(withFile('prototype.html', own))).toEqual([]);
    const calls = `<script>Array.from('ABC');\ngsap.from('.card'); say('to import "a.csv"');
      el.innerHTML = '<img src="' + icons[i] + '">';</script>`;
    expect(problemsOf(withFile('prototype.html', calls))).toEqual([]);
  });

  it('refuses secrets without repeating them, and files over the cap', () => {
    const secret = problemsOf(withFile('prototype.html', '<p>AKIAIOSFODNN7EXAMPLE</p>')).join();
    expect(secret).toContain('AWS access key id');
    expect(secret).not.toContain('AKIA');
    const big = { name: 'big.png', bytes: new Uint8Array(10 * 1024 * 1024 + 1) };
    expect(problemsOf(input({ files: [...input().files, big] })).join()).toContain('10 MB');
  });

  it('rejects a comment limit it cannot work with', () => {
    expect(() => packageDesign(input({ maxComment: 100 }))).toThrow(DesignError);
    expect(() => packageDesign(input({ maxComment: Number.NaN }))).toThrow(DesignError);
  });
});

describe('packageDesign layout', () => {
  it('inlines text and uploads images when the tracker takes only images', () => {
    const p = packaged();
    expect(p.revision).toMatch(/^design-[0-9a-f]{12}$/);
    expect(p.comments).toHaveLength(1);
    expect(p.uploads.map((u) => u.name)).toEqual(['desktop.png']);
    expect(p.pending).toEqual([]);
    expect(p.comments[0]).toContain(`![${p.revision}-desktop.png](./${p.revision}-desktop.png)`);
  });

  it('uploads the prototype too when the tracker takes everything', () => {
    const p = packaged({ uploads: true });
    expect(p.uploads.map((u) => u.name)).toEqual(['prototype.html', 'desktop.png']);
    expect(p.comments[0]).not.toContain('<button>');
    expect(p.comments[0]).not.toContain('](./');
  });

  it('lists images as pending when nothing can be uploaded', () => {
    const p = packaged({ uploads: [] });
    expect(p.uploads).toEqual([]);
    expect(p.pending.map((f) => f.name)).toEqual(['desktop.png']);
    expect(p.comments[0]).toContain('pending upload');
  });

  it('leaves a prototype that needs too many comments for the user', () => {
    const huge = `${html}${'x'.repeat(4000 * (MAX_PARTS + 1))}`;
    const p = packaged({ ...withFile('prototype.html', huge), maxComment: 4000 });
    expect(p.pending.map((f) => f.name)).toEqual(['prototype.html']);
    expect(restore(posted(p)).missing.join()).toContain('prototype.html');
  });

  it('gives a new revision for any change of content or requirements, and only then', () => {
    const { revision } = packaged();
    expect(packaged({ now: new Date('2027-01-01T00:00:00Z') }).revision).toBe(revision);
    expect(packaged(withFile('prototype.html', `${html}<p>`)).revision).not.toBe(revision);
    expect(packaged({ issueBody: issueBody.replace('slow', 'late') }).revision).not.toBe(revision);
  });

  it('keeps the approval from mentioning people or breaking the comment', () => {
    const p = packaged({ approval: 'ok `x`\n@someone\n```' });
    expect(p.comments[0]).toContain("`ok 'x' @someone '''`");
    expect(restore(posted(p)).state).toBe('current');
  });
});

describe('restoreDesign', () => {
  it('rebuilds a long design split over comments, whatever the line endings', () => {
    const long = `${html}${'<p>é😀 ```</p>\n'.repeat(400)}<i>${'😀'.repeat(3001)}</i>\n`;
    const p = packaged({ ...withFile('prototype.html', long), maxComment: 4000 });
    expect(p.comments.length).toBeGreaterThan(2);
    for (const c of p.comments) expect(c.length).toBeLessThanOrEqual(4000);
    const crlf = posted(p).map((c) => ({ ...c, body: c.body.replace(/\n/g, '\r\n') }));
    const r = restore([{ author: 'x', body: 'nice' }, ...crlf]);
    expect(r).toMatchObject({ state: 'current', revision: p.revision, missing: [], changes: [] });
    expect(r.texts.get('prototype.html')).toBe(long);
    expect(r.texts.get('design.md')).toBe(notes);
    expect(r.images).toEqual([{ name: 'desktop.png', url: 'https://example.com/assets/1' }]);
  });

  it('reports a partial upload as incomplete', () => {
    const p = packaged({
      ...withFile('prototype.html', html + 'y\n'.repeat(4000)),
      maxComment: 4000,
    });
    const r = restore(posted(p).slice(0, -1));
    expect(r.state).toBe('incomplete');
    expect(r.missing.join()).toContain('prototype.html: parts are missing');
    // gh leaves the local path in place when an upload fails.
    const noImage = restore(packaged().comments.map((body) => ({ author: 'robert', body })));
    expect(noImage.missing.join()).toContain('desktop.png');
  });

  it('finds an image the user dragged in later', () => {
    const p = packaged({ uploads: [] });
    expect(restore(posted(p)).state).toBe('incomplete');
    const img = `<img width="9" alt="${p.revision}-desktop" src="https://example.com/2" />`;
    expect(restore([...posted(p), { author: 'robert', body: img }]).state).toBe('current');
  });

  it('does not take one preview for another with a longer name', () => {
    const image = (name: string) => ({ name, bytes: new Uint8Array([1]) });
    const files = [...input().files, image('error-mobile.png'), image('error.png')];
    const p = packaged({ files });
    const each = p.comments.map((body) => ({
      author: 'robert',
      body: body.replace(/\]\(\.\/design-[0-9a-f]+-/g, '](https://example.com/'),
    }));
    const urls = Object.fromEntries(restore(each).images.map((i) => [i.name, i.url]));
    expect(urls).toMatchObject({
      'error.png': 'https://example.com/error.png',
      'error-mobile.png': 'https://example.com/error-mobile.png',
    });
    const without = each.map((c) => ({
      ...c,
      body: c.body.replace('](https://example.com/error.png)', '](./error.png)'),
    }));
    expect(restore(without).state).toBe('incomplete');
    expect(problemsOf(input({ files: [...files, image('error.jpg')] })).join()).toContain(
      'its own name',
    );
  });

  it('checks downloaded attachments, and refuses an altered one', () => {
    const p = packaged({ uploads: true });
    const get = (page: string) =>
      restoreDesign({
        snapshot: { body: issueBody, comments: p.comments.map((body) => ({ body })) },
        anonymous: true,
        attachments: new Map([
          [`${p.revision}-prototype.html`, bytes(page)],
          [`${p.revision}-desktop.png`, new Uint8Array([1])],
        ]),
      });
    expect(get(html).state).toBe('current');
    expect(get(`${html}<b>`)).toMatchObject({ state: 'incomplete' });
  });

  it('names the criteria that changed, and ignores ticks, context and attachments', () => {
    const c = posted(packaged());
    const same = `${issueBody.replace('[ ]', '[x]').replace('export.ts', 'csv.ts')}\n## Attachments\n\n- a`;
    expect(restore(c, same).state).toBe('current');
    const r = restore(c, issueBody.replace('a message shows', 'a toast shows'));
    expect(r).toMatchObject({ state: 'stale', changes: ['AC-2 changed'] });
    expect(r.texts.size).toBe(2);
    expect(requirementChanges(requirementsOf(issueBody), requirementsOf('plain'))).toEqual([
      'AC-1 was removed',
      'AC-2 was removed',
    ]);
    expect(restore(c, issueBody.replace('slow', 'late')).changes).toHaveLength(1);
  });

  it('takes the newest approval and keeps the earlier ones listed', () => {
    const a = packaged();
    const b = packaged({
      ...withFile('prototype.html', `${html}<p>`),
      now: new Date('2026-12-30T10:00:00Z'),
    });
    expect(restore([...posted(b), ...posted(a)])).toMatchObject({
      state: 'current',
      revision: b.revision,
      earlier: [a.revision],
    });
  });

  it('does not fall back quietly when a newer design arrived without its manifest', () => {
    const a = posted(packaged());
    const b = posted(packaged(withFile('prototype.html', `${html}<p>`))).map((c) => ({
      ...c,
      body: c.body.replace('"version": 1', '"version": '),
    }));
    expect(restore([...a, ...b])).toMatchObject({ state: 'incomplete' });
    expect(restore([...b, ...a]).state).toBe('current');
  });

  it('ignores a tick on a nested checkbox', () => {
    const nested = issueBody.replace('downloads.', 'downloads.\n  - [ ] as CSV');
    const c = posted(packaged({ issueBody: nested }));
    expect(restore(c, nested.replace('  - [ ]', '  - [x]')).state).toBe('current');
  });

  it('never accepts a design from someone who may not approve', () => {
    const forged = posted(packaged(), 'stranger');
    expect(() => restoreDesign({ snapshot: { body: issueBody, comments: forged } })).toThrow(
      /--author/,
    );
    expect(restore(forged)).toMatchObject({ state: 'none', ignoredAuthors: ['stranger'] });
    const anonymous = forged.map(({ body }) => ({ body }));
    expect(() => restore(anonymous)).toThrow(/no author/);
    expect(() => restoreDesign({ snapshot: { body: issueBody, comments: anonymous } })).toThrow(
      /--local/,
    );
  });

  it('rejects a manifest that was edited', () => {
    const edited = posted(packaged()).map((c) => ({
      ...c,
      body: c.body.replace(/"sha256": "../, '"sha256": "00'),
    }));
    expect(restore(edited)).toMatchObject({ state: 'incomplete', texts: new Map() });
    expect(restore([{ author: 'robert', body: 'no design here' }]).state).toBe('none');
  });
});

describe('parseIssueSnapshot', () => {
  it('reads author names from the shapes trackers use', () => {
    const text = JSON.stringify({
      body: null,
      comments: [
        'plain',
        { body: 'a', author: { login: 'robert' } },
        { body: 'b', author: 'jo' },
        { body: 'c', author: null },
        { body: 'd', user: { login: 'rest' } },
      ],
    });
    expect(parseIssueSnapshot(text, 'i.json')).toEqual({
      body: '',
      comments: [
        { body: 'plain', author: undefined },
        { body: 'a', author: 'robert' },
        { body: 'b', author: 'jo' },
        { body: 'c', author: 'unknown' },
        { body: 'd', author: 'rest' },
      ],
    });
  });

  it('puts comments oldest first when they carry a time', () => {
    const read = (...comments: unknown[]) =>
      parseIssueSnapshot(JSON.stringify({ body: '', comments }), 'i').comments.map((c) => c.body);
    const late = { body: 'late', createdAt: '2026-12-02T00:00:00Z' };
    expect(read(late, { body: 'early', created_at: '2026-12-01T00:00:00Z' })).toEqual([
      'early',
      'late',
    ]);
    expect(read(late, { body: 'no time' })).toEqual(['late', 'no time']);
  });

  it('refuses an issue saved without its comments', () => {
    expect(() => parseIssueSnapshot('{"body":"x"}', 'i.json')).toThrow(/every comment/);
    expect(() => parseIssueSnapshot('nope', 'i.json')).toThrow(/not valid JSON/);
  });
});
