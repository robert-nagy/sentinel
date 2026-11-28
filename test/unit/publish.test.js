// The release flow of ADR-0010 against a throwaway repository with a bare `origin`.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUNDLE_NAME, toJsonText } from '../../scripts/plugin-lib.js';
import { publishOptions, publishRelease, releaseNotes } from '../../scripts/publish-lib.js';
import { GIT_IDENTITY, REPO_URL, pluginFixture } from '../helpers/plugin-fixture.js';

const CHANGELOG = '# p\n\n## 1.0.0\n\n- New thing.\n\n## 0.9.0\n\n- Old thing.\n';

let root;
let origin;
let write;
let git;
let bundle;
let first;
let createRelease;

/** The commit `ref` points to on origin, or '' when origin has no such ref. */
const onOrigin = (ref) => git('ls-remote', 'origin', ref).split('\t')[0];

const publish = (options = {}) =>
  publishRelease(root, { build: () => bundle, createRelease, ...options });

function commitOnMain(message) {
  write('notes.txt', `${message}\n`);
  git('add', '-A');
  git('commit', '-q', '-m', message);
  git('push', '-q', 'origin', 'HEAD:refs/heads/main');
  return git('rev-parse', 'HEAD');
}

beforeEach(() => {
  for (const [name, value] of Object.entries(GIT_IDENTITY)) vi.stubEnv(name, value);
  root = mkdtempSync(join(tmpdir(), 'sentinel-publish-'));
  origin = mkdtempSync(join(tmpdir(), 'sentinel-origin-'));
  const fixture = pluginFixture(root);
  ({ write, git } = fixture);
  bundle = fixture.writePlugin();
  write('CHANGELOG.md', CHANGELOG);
  git('init', '-q');
  git('init', '-q', '--bare', origin);
  git('remote', 'add', 'origin', origin);
  first = commitOnMain('main 1');
  // `gh release create` creates the tag on the server.
  createRelease = vi.fn(({ tag, commit }) => {
    git('push', '-q', 'origin', `${commit}:refs/tags/${tag}`);
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
  rmSync(origin, { recursive: true, force: true });
});

describe('publishRelease', () => {
  it('does nothing when the tag already exists', () => {
    git('push', '-q', 'origin', `${first}:refs/tags/v1.0.0`);
    expect(publish()).toEqual({ released: '' });
    expect(createRelease).not.toHaveBeenCalled();
    expect(onOrigin('refs/heads/release')).toBe('');
  });

  it('creates the release branch with a bundle in every skill and releases that commit', () => {
    const { released, commit } = publish();
    expect(released).toBe('v1.0.0');
    expect(onOrigin('refs/heads/release')).toBe(commit);
    const files = git('ls-tree', '-r', '--name-only', commit).split('\n');
    for (const skill of ['one', 'two']) {
      expect(files).toContain(`plugins/sentinel/skills/${skill}/scripts/${BUNDLE_NAME}`);
    }
    expect(createRelease).toHaveBeenCalledWith({
      tag: 'v1.0.0',
      commit,
      notes: '- New thing.',
    });
  });

  it('moves a bootstrapped release branch forward', () => {
    git('push', '-q', 'origin', `${first}:refs/heads/release`);
    const second = commitOnMain('main 2');
    const { commit } = publish();
    expect(git('log', '--format=%P', '-1', commit)).toBe(second);
    expect(onOrigin('refs/heads/release')).toBe(commit);
  });

  it('refuses a commit that is not on origin/main', () => {
    write('notes.txt', 'unmerged\n');
    git('commit', '-q', '-a', '-m', 'on the version PR branch');
    expect(() => publish()).toThrow(/is not on origin\/main/);
    expect(onOrigin('refs/heads/release')).toBe('');
    expect(createRelease).not.toHaveBeenCalled();
  });

  it('refuses an older commit than the one release was built from', () => {
    commitOnMain('main 2');
    // A release whose tag was never created, so a re-run of an older job gets this far.
    createRelease = vi.fn();
    const { commit } = publish();
    git('checkout', '-q', first);
    expect(() => publish()).toThrow(/refusing to roll it back/);
    expect(onOrigin('refs/heads/release')).toBe(commit);
  });

  it('refuses to roll back a bootstrapped release branch', () => {
    const second = commitOnMain('main 2');
    git('push', '-q', 'origin', `${second}:refs/heads/release`);
    git('checkout', '-q', first);
    expect(() => publish()).toThrow(/refusing to roll it back/);
    expect(onOrigin('refs/heads/release')).toBe(second);
  });

  it('can be retried after creating the GitHub Release failed', () => {
    const working = createRelease;
    createRelease = vi.fn(() => {
      throw new Error('gh failed');
    });
    expect(() => publish()).toThrow('gh failed');
    const failed = onOrigin('refs/heads/release');

    createRelease = working;
    const { released, commit } = publish();
    expect(released).toBe('v1.0.0');
    expect(git('log', '--format=%P', '-1', commit)).toBe(`${failed} ${first}`);
    expect(onOrigin('refs/tags/v1.0.0')).toBe(commit);
  });

  it('aborts when building the plugin changes a tracked file', () => {
    const build = () => {
      write(
        'package.json',
        toJsonText({ name: 'changed', version: '1.0.0', repository: { url: REPO_URL } }),
      );
      return bundle;
    };
    expect(() => publish({ build })).toThrow(/changed tracked files/);
    expect(onOrigin('refs/heads/release')).toBe('');
  });

  it('pushes nothing on a dry run', () => {
    const log = vi.fn();
    expect(publish({ dryRun: true, log })).toEqual({ released: '' });
    expect(log).toHaveBeenCalledWith('dry run: nothing pushed');
    expect(onOrigin('refs/heads/release')).toBe('');
    expect(createRelease).not.toHaveBeenCalled();
  });
});

describe('publishOptions', () => {
  it('publishes with no argument', () => {
    expect(publishOptions([], {})).toEqual({ dryRun: false });
  });

  it('takes --dry-run', () => {
    expect(publishOptions(['--dry-run'], {})).toEqual({ dryRun: true });
  });

  it('treats `npm run release --dry-run`, whose flag npm keeps, as a dry run', () => {
    expect(publishOptions([], { npm_config_dry_run: 'true' })).toEqual({ dryRun: true });
  });

  it.each(['--dryrun', '-n', 'extra'])('refuses %s instead of publishing', (arg) => {
    expect(() => publishOptions(['--dry-run', arg], {})).toThrow(`unknown option ${arg}`);
  });
});

describe('releaseNotes', () => {
  it('takes the section of the version, without its heading', () => {
    expect(releaseNotes(CHANGELOG, '1.0.0')).toBe('- New thing.');
    expect(releaseNotes(CHANGELOG, '0.9.0')).toBe('- Old thing.');
  });

  it('falls back to one line when the changelog has no such section', () => {
    expect(releaseNotes(CHANGELOG, '2.0.0')).toBe('Release v2.0.0.');
  });
});
