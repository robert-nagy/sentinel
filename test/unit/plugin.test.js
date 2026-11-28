import process from 'node:process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUNDLE_NAME,
  PATHS,
  RELEASE_BRANCH,
  checkConsistency,
  checkNoTrackedBundle,
  checkReleaseCommit,
  deriveCodexMarketplace,
  deriveCursorMarketplace,
  releaseCommit,
  releaseTree,
  repositoryUrl,
  skillDirs,
  sourcePath,
  toJsonText,
  verifyFresh,
} from '../../scripts/plugin-lib.js';
import {
  FAKE_BUNDLE,
  GIT_IDENTITY,
  REPO_URL,
  claudePlugin,
  gitSource,
  marketplace,
  pluginFixture,
} from '../helpers/plugin-fixture.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

let root;
let bundle;
let write;
let git;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sentinel-plugin-'));
  const fixture = pluginFixture(root);
  ({ write, git } = fixture);
  bundle = fixture.writePlugin();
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

  const writeSource = (source) => {
    const plugins = [{ name: 'tool', source, description: 'x' }];
    write(PATHS.claudeMarketplace, toJsonText({ ...marketplace, plugins }));
  };

  it('flags a relative source, which would install a plugin without a bundle', () => {
    writeSource('./plugins/sentinel');
    expect(checkConsistency(root, bundle).join('\n')).toContain(
      'source is "./plugins/sentinel", expected a git-subdir source',
    );
  });

  it('flags a source path other than the plugin folder', () => {
    writeSource({ ...gitSource, path: 'plugins/other' });
    expect(checkConsistency(root, bundle).join('\n')).toContain(
      'source.path is "plugins/other", expected "plugins/sentinel"',
    );
  });

  it('flags an extra source key, such as a sha that pins another commit', () => {
    writeSource({ ...gitSource, sha: 'a'.repeat(40) });
    expect(checkConsistency(root, bundle).join('\n')).toContain('source.sha is not allowed');
  });

  it.each([
    ['an unsupported', { source: 'github', repo: 'a/b' }],
    ['a missing', undefined],
  ])('reports %s source as a problem instead of throwing', (_, source) => {
    writeSource(source);
    expect(checkConsistency(root, bundle).join('\n')).toContain('unsupported plugin source');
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

describe('verifyFresh', () => {
  const copy = (skill) => `plugins/sentinel/skills/${skill}/scripts/${BUNDLE_NAME}`;
  const build = () => bundle;

  it('passes when every skill holds the fresh build', () => {
    write(copy('one'), FAKE_BUNDLE);
    write(copy('two'), FAKE_BUNDLE);
    expect(verifyFresh(root, { build })).toEqual([]);
  });

  it('names a missing copy and a stale one', () => {
    write(copy('two'), `${FAKE_BUNDLE}// changed\n`);
    expect(verifyFresh(root, { build })).toEqual([
      `${copy('one')} is missing`,
      `${copy('two')} is stale: it does not match a fresh build of src/`,
    ]);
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
    expect(problems[0]).toContain('ADR-0010');
  });
});

describe('release commit', () => {
  let main;

  beforeEach(() => {
    // releaseCommit runs git with this process's environment, as the release job does.
    for (const [name, value] of Object.entries(GIT_IDENTITY)) vi.stubEnv(name, value);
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

  describe('checkReleaseCommit', () => {
    const build = (mainCommit) =>
      releaseCommit(root, {
        tree: releaseTree(root, mainCommit, bundle),
        mainCommit,
        releaseHead: undefined,
        message: 'release v1.0.0',
      });

    it('accepts a release commit that only adds the bundle to a main commit', () => {
      expect(checkReleaseCommit(root, { commit: build(main), mainRef: main })).toEqual([]);
    });

    it('accepts the bootstrap, where release is a main commit itself', () => {
      expect(checkReleaseCommit(root, { commit: main, mainRef: main })).toEqual([]);
    });

    it('names a file that differs from the main commit it was built from', () => {
      git('checkout', '-q', build(main));
      write('plugins/sentinel/skills/one/SKILL.md', 'changed\n');
      git('commit', '-q', '-a', '--amend', '--no-edit');
      expect(checkReleaseCommit(root, { mainRef: main })).toEqual([
        expect.stringContaining('plugins/sentinel/skills/one/SKILL.md differs from'),
      ]);
    });

    it('names an extra file whose name only looks like the bundle', () => {
      const extra = `plugins/sentinel/skills/one/scripts/${BUNDLE_NAME.replace('.', '-')}`;
      git('checkout', '-q', build(main));
      write(extra, 'not the bundle\n');
      git('add', extra);
      git('commit', '-q', '--amend', '--no-edit');
      expect(checkReleaseCommit(root, { mainRef: main })).toEqual([
        expect.stringContaining(`${extra} differs from`),
      ]);
    });

    it('flags a release commit built from a commit that is not on main', () => {
      write('notes.txt', 'unmerged\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'unmerged');
      const commit = build(git('rev-parse', 'HEAD'));
      expect(checkReleaseCommit(root, { commit, mainRef: main })).toEqual([
        `${commit} was not built from a commit of ${main}`,
      ]);
    });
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

  it('verifies the release branch when the check is dispatched from main', () => {
    const workflow = readFileSync(join(repoRoot, '.github/workflows/release-verify.yml'), 'utf8');
    expect(workflow).toContain(
      "ref: ${{ github.ref == 'refs/heads/main' && 'release' || github.ref }}",
    );
  });

  it('publishes from the release workflow, which needs the explicit flag', () => {
    const workflow = readFileSync(join(repoRoot, '.github/workflows/release.yml'), 'utf8');
    expect(workflow).toContain('run: npm run release -- --publish\n');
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
