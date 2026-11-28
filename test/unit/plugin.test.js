import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUNDLE_NAME,
  PATHS,
  RELEASE_BRANCH,
  checkConsistency,
  checkNoTrackedBundle,
  deriveCodexMarketplace,
  deriveCursorMarketplace,
  deriveManifests,
  releaseCommit,
  releaseTree,
  repositoryUrl,
  skillDirs,
  sourcePath,
  toJsonText,
} from '../../scripts/plugin-lib.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const REPO_URL = 'https://github.com/acme/tool.git';

// A stand-in for the real bundle: answers the two commands check:plugin runs.
const FAKE_BUNDLE = [
  "const args = process.argv.slice(2).join(' ');",
  "if (args === '--version') process.stdout.write('1.0.0\\n');",
  'else if (args === \'config schema\') process.stdout.write(\'{"type":"object"}\\n\');',
  '',
].join('\n');

const gitSource = {
  source: 'git-subdir',
  url: REPO_URL,
  path: 'plugins/sentinel',
  ref: RELEASE_BRANCH,
};
const marketplace = {
  name: 'acme',
  owner: { name: 'Acme' },
  metadata: { description: 'd' },
  plugins: [{ name: 'tool', source: gitSource, description: 'x', category: 'development' }],
};
const claudePlugin = { name: 'tool', version: '1.0.0', description: 'x', keywords: ['k'] };

let root;
let bundle;

function write(relPath, content) {
  const target = join(root, relPath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
}

function git(...args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.com',
    },
  }).trim();
}

function writeFixture() {
  write(
    'package.json',
    toJsonText({ name: 'p', version: '1.0.0', repository: { url: `git+${REPO_URL}` } }),
  );
  write(PATHS.claudeMarketplace, toJsonText(marketplace));
  write(PATHS.claudePlugin, toJsonText(claudePlugin));
  for (const [path, value] of Object.entries(deriveManifests(root))) write(path, toJsonText(value));
  for (const skill of ['one', 'two']) {
    write(`plugins/sentinel/skills/${skill}/SKILL.md`, `---\nname: ${skill}\n---\n`);
  }
  write(PATHS.schema, toJsonText({ type: 'object' }));
  write('fake-bundle.mjs', FAKE_BUNDLE);
  bundle = join(root, 'fake-bundle.mjs');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sentinel-plugin-'));
  writeFixture();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('derived manifests', () => {
  it('gives Codex the same git source as Claude', () => {
    const codex = deriveCodexMarketplace(marketplace);
    expect(codex.plugins[0]?.source).toEqual({
      source: 'git-subdir',
      url: REPO_URL,
      path: './plugins/sentinel',
      ref: RELEASE_BRANCH,
    });
  });

  it('keeps a local source for Codex when Claude has a relative path', () => {
    const local = { ...marketplace, plugins: [{ name: 'tool', source: './plugins/tool' }] };
    expect(deriveCodexMarketplace(local).plugins[0]?.source).toEqual({
      source: 'local',
      path: './plugins/tool',
    });
  });

  it('gives Cursor a relative path without a leading ./', () => {
    expect(deriveCursorMarketplace(marketplace).plugins[0]?.source).toBe('plugins/sentinel');
  });

  it('reads the plugin folder from either source form', () => {
    expect(sourcePath('./plugins/x')).toBe('plugins/x');
    expect(sourcePath(gitSource)).toBe('plugins/sentinel');
    expect(() => sourcePath({ source: 'github', repo: 'a/b' })).toThrow(/unsupported/);
  });

  it('strips git+ from the repository url', () => {
    expect(repositoryUrl({ repository: { url: `git+${REPO_URL}` } })).toBe(REPO_URL);
    expect(repositoryUrl({ repository: REPO_URL })).toBe(REPO_URL);
    expect(() => repositoryUrl({})).toThrow(/no repository/);
  });
});

describe('checkConsistency', () => {
  it('passes for a consistent plugin', () => {
    expect(checkConsistency(root, bundle)).toEqual([]);
  });

  it('finds the skills', () => {
    expect(skillDirs(root)).toEqual(['plugins/sentinel/skills/one', 'plugins/sentinel/skills/two']);
  });

  it('flags a hand-edited generated manifest', () => {
    write(PATHS.codexMarketplace, toJsonText({ name: 'tampered', plugins: [] }));
    expect(checkConsistency(root, bundle).join('\n')).toContain('does not match');
  });

  it('flags a version that differs from package.json', () => {
    write(
      'package.json',
      toJsonText({ name: 'p', version: '2.0.0', repository: { url: REPO_URL } }),
    );
    expect(checkConsistency(root, bundle).join('\n')).toContain('differs from package.json');
  });

  it('flags a catalog that does not point at the release branch of this repository', () => {
    const wrong = { ...gitSource, url: 'https://github.com/other/repo.git', ref: 'main' };
    write(
      PATHS.claudeMarketplace,
      toJsonText({ ...marketplace, plugins: [{ name: 'tool', source: wrong }] }),
    );
    const text = checkConsistency(root, bundle).join('\n');
    expect(text).toContain('source.url');
    expect(text).toContain('source.ref is "main", expected "release"');
  });

  it('flags a bundle whose version differs from package.json', () => {
    write(
      'package.json',
      toJsonText({ name: 'p', version: '1.0.1', repository: { url: REPO_URL } }),
    );
    write(PATHS.claudePlugin, toJsonText({ ...claudePlugin, version: '1.0.1' }));
    expect(checkConsistency(root, bundle).join('\n')).toContain('the bundle reports version');
  });

  it('flags a schema that does not match the bundle', () => {
    write(PATHS.schema, toJsonText({ type: 'string' }));
    expect(checkConsistency(root, bundle).join('\n')).toContain('does not match the bundle');
  });

  it('flags a bundle that does not run', () => {
    expect(checkConsistency(root, join(root, 'missing.mjs')).join('\n')).toContain(
      'the bundle does not run',
    );
  });
});

describe('checkNoTrackedBundle', () => {
  beforeEach(() => {
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
  });

  it('passes when no bundle copy is tracked, even if one is on disk', () => {
    write(`plugins/sentinel/skills/one/scripts/${BUNDLE_NAME}`, FAKE_BUNDLE);
    expect(checkNoTrackedBundle(root)).toEqual([]);
  });

  it('names every tracked bundle copy', () => {
    for (const skill of ['one', 'two']) {
      write(`plugins/sentinel/skills/${skill}/scripts/${BUNDLE_NAME}`, FAKE_BUNDLE);
    }
    git('add', '-A');
    const problems = checkNoTrackedBundle(root);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain(`plugins/sentinel/skills/one/scripts/${BUNDLE_NAME} is tracked`);
    expect(problems[0]).toContain('ADR-0009');
  });
});

describe('release commit', () => {
  let main;

  beforeEach(() => {
    // releaseCommit runs git with this process's environment, as the release job does.
    vi.stubEnv('GIT_AUTHOR_NAME', 't');
    vi.stubEnv('GIT_AUTHOR_EMAIL', 't@example.com');
    vi.stubEnv('GIT_COMMITTER_NAME', 't');
    vi.stubEnv('GIT_COMMITTER_EMAIL', 't@example.com');
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'main 1');
    main = git('rev-parse', 'HEAD');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('adds the bundle to every skill and leaves the index and working tree alone', () => {
    const tree = releaseTree(root, main, bundle);
    const files = git('ls-tree', '-r', '--name-only', tree).split('\n');
    expect(files).toContain(`plugins/sentinel/skills/one/scripts/${BUNDLE_NAME}`);
    expect(files).toContain(`plugins/sentinel/skills/two/scripts/${BUNDLE_NAME}`);
    expect(files).toContain('package.json');
    expect(git('show', `${tree}:plugins/sentinel/skills/two/scripts/${BUNDLE_NAME}`)).toBe(
      FAKE_BUNDLE.trim(),
    );
    expect(git('status', '--porcelain')).toBe('');
  });

  it('fast-forwards the release branch and keeps main in its history', () => {
    const first = releaseCommit(root, {
      tree: releaseTree(root, main, bundle),
      mainCommit: main,
      releaseHead: undefined,
      message: 'release v1.0.0',
    });
    expect(git('log', '--format=%P', '-1', first)).toBe(main);

    write('CHANGELOG.md', '## 1.0.1\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'main 2');
    const main2 = git('rev-parse', 'HEAD');
    const second = releaseCommit(root, {
      tree: releaseTree(root, main2, bundle),
      mainCommit: main2,
      releaseHead: first,
      message: 'release v1.0.1',
    });
    expect(git('log', '--format=%P', '-1', second)).toBe(`${first} ${main2}`);
    expect(() => git('merge-base', '--is-ancestor', first, second)).not.toThrow();
    expect(() => git('merge-base', '--is-ancestor', main2, second)).not.toThrow();
  });

  it('uses main as the only parent when the release head is already in its history', () => {
    const commit = releaseCommit(root, {
      tree: releaseTree(root, main, bundle),
      mainCommit: main,
      releaseHead: main,
      message: 'bootstrap',
    });
    expect(git('log', '--format=%P', '-1', commit)).toBe(main);
  });
});

describe('this repository', () => {
  const freshBundle = process.env.SENTINEL_BUNDLE ?? join(repoRoot, 'dist-bundle', BUNDLE_NAME);

  it('has a consistent plugin', () => {
    expect(checkConsistency(repoRoot, freshBundle)).toEqual([]);
  });

  it('tracks no bundle copy on this branch', () => {
    expect(checkNoTrackedBundle(repoRoot)).toEqual([]);
  });

  it('installs under the name sentinel from the marketplace robert-nagy', () => {
    const catalog = JSON.parse(readFileSync(join(repoRoot, PATHS.claudeMarketplace), 'utf8'));
    expect(catalog.name).toBe('robert-nagy');
    expect(catalog.plugins.map((p) => p.name)).toContain('sentinel');
  });
});
