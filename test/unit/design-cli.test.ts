import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main, type CliDeps } from '../../src/cli/index.js';
import { NOTES_SECTIONS } from '../../src/core/design.js';
import { ExitCode } from '../../src/core/exit-codes.js';
import { nodeFiles } from '../../src/core/fs.js';

const png = fileURLToPath(new URL('../fixtures/attachments/screenshot.png', import.meta.url));
let repo: string;
beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'sentinel-design-'));
  await mkdir(join(repo, '.git'));
  await writeFile(
    join(repo, 'sentinel.config.json'),
    JSON.stringify({ issueProvider: { tracker: 'local' } }),
  );
});
afterEach(async () => {
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  let exitCode = 0;
  const deps: CliDeps = {
    run: () =>
      Promise.resolve({ exitCode: 1, stdout: '', stderr: '', notFound: true, timedOut: false }),
    files: nodeFiles,
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    setExitCode: (c) => {
      exitCode = c;
    },
    nodeVersion: '22.11.0',
    platform: 'linux',
    cwd: repo,
    homeDir: join(repo, 'home'),
    env: { XDG_CONFIG_HOME: join(repo, 'xdg'), APPDATA: join(repo, 'appdata') },
    now: () => new Date('2026-12-29T12:00:00Z'),
  };
  await main(['node', 'sentinel', ...args], deps);
  return { text: out.join('\n'), err: err.join('\n'), exitCode };
}
interface Packaged {
  revision: string;
  comments: string[];
  uploads: { path: string }[];
  ignored: string[];
}
const html = '<!doctype html>\n<h3>Export</h3>\n';
const notes = NOTES_SECTIONS.map((s) => `## ${s.heading}\n\n### Detail\n\nAC-1 is covered.\n`).join(
  '\n',
);
const saveIssue = async () => {
  await writeFile(join(repo, 'issue.json'), (await run('issue', 'get', '1', '--json')).text);
};

describe('sentinel design', () => {
  it('goes from a workspace to the local tracker and back', async () => {
    await run(
      'issue',
      'create',
      '--title',
      'Export invoices',
      '--body',
      '## Acceptance criteria\n\n- [ ] AC-1: Given a, when b, then c.',
    );
    await saveIssue();
    const created = JSON.parse((await run('design', 'new', '1', '--json')).text) as {
      dir: string;
      alreadyExisted: boolean;
    };
    expect(created.alreadyExisted).toBe(false);
    expect(await readFile(join(repo, '.sentinel', 'state', '.gitignore'), 'utf8')).toContain('*');

    const pack = ['design', 'package', '1', '--issue-file', 'issue.json', '--tracker-uploads'];
    const early = await run(...pack, '--approval', 'yes');
    expect(early.exitCode).toBe(ExitCode.Refine);
    expect(early.text).toContain('prototype.html is missing');

    await writeFile(join(created.dir, 'design.md'), notes);
    await writeFile(join(created.dir, 'prototype.html'), html);
    await writeFile(join(created.dir, 'options.html'), 'draft');
    await copyFile(png, join(created.dir, 'desktop.png'));
    const again = await run('design', 'new', '1', '--json');
    expect(again.text).toContain('"alreadyExisted": true');
    expect(await readFile(join(created.dir, 'design.md'), 'utf8')).toBe(notes);

    const result = await run(...pack, '--approval', 'yes, ship it', '--json');
    expect(result.exitCode).toBe(0);
    const p = JSON.parse(result.text) as Packaged;
    expect(p.ignored).toEqual(['options.html']);
    expect(p.uploads).toHaveLength(2);

    const restore = ['design', 'restore', '1', '--issue-file', 'issue.json', '--local'];
    expect((await run(...restore)).text).toBe('none');
    for (const path of p.comments) await run('issue', 'comment', '1', '--body-file', path);
    await saveIssue();
    const partial = await run(...restore);
    expect(partial.exitCode).toBe(ExitCode.Refine);
    expect(partial.text).toContain(`incomplete ${p.revision}`);

    for (const { path } of p.uploads) await run('issue', 'attach', '1', path);
    await saveIssue();
    await rm(created.dir, { recursive: true });
    const done = await run(...restore, '--attachments', 'docs/issues/attachments/1', '--json');
    expect(done.exitCode).toBe(0);
    const restored = JSON.parse(done.text) as {
      state: string;
      files: { name: string; path: string }[];
    };
    expect(restored.state).toBe('current');
    const page = restored.files.find((f) => f.name === 'prototype.html');
    expect(await readFile(page?.path ?? '', 'utf8')).toBe(html);
    const text = restored.files.find((f) => f.name === 'design.md');
    expect(await readFile(text?.path ?? '', 'utf8')).toBe(notes);
  });

  it('takes an author name that contains a comma', async () => {
    const comment = {
      author: { displayName: 'Nagy, Robert' },
      body: '`sentinel-design design-0123456789ab design.md part 1 of 1`\n\n```\nx\n```',
    };
    await writeFile(join(repo, 'issue.json'), JSON.stringify({ body: '', comments: [comment] }));
    const base = ['design', 'restore', '1', '--issue-file', 'issue.json', '--author'];
    expect((await run(...base, 'Nagy, Robert')).text).toContain('incomplete design-0123456789ab');
  });

  it('reports a missing issue file, folder or a bad kind with exit 1', async () => {
    const gone = await run('design', 'restore', '1', '--issue-file', 'gone.json');
    expect(gone).toMatchObject({ exitCode: ExitCode.Failure });
    expect(gone.err).toContain('issue file not found');
    await writeFile(join(repo, 'issue.json'), '{"body":"","comments":[]}');
    const base = ['design', 'package', '1', '--issue-file', 'issue.json', '--approval', 'yes'];
    expect((await run(...base)).err).toContain('folder not found');
    await run('design', 'new', '1');
    expect((await run(...base, '--upload-kinds', 'html')).err).toContain('invalid --upload-kinds');
    expect((await run('design', 'new', '../x')).exitCode).toBe(ExitCode.Failure);
  });
});

describe('sentinel issue attachments --upload-kinds', () => {
  it('attaches only the kinds the tracker takes', async () => {
    await copyFile(png, join(repo, 'a.png'));
    await writeFile(join(repo, 'a.zip'), new Uint8Array([80, 75, 0, 1]));
    const r = await run('issue', 'attachments', 'a.png', 'a.zip', '--upload-kinds', 'image,video');
    expect(r.text).toMatch(/^attach\s+a\.png/m);
    expect(r.text).toMatch(/^pending-upload\s+a\.zip/m);
  });
});
