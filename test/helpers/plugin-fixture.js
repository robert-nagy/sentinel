// A minimal plugin repository for the build and release tests.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { PATHS, RELEASE_BRANCH, deriveManifests, toJsonText } from '../../scripts/plugin-lib.js';

export const REPO_URL = 'https://github.com/acme/tool.git';

// A stand-in for the real bundle: answers the two commands check:plugin runs.
export const FAKE_BUNDLE = [
  "const args = process.argv.slice(2).join(' ');",
  "if (args === '--version') process.stdout.write('1.0.0\\n');",
  'else if (args === \'config schema\') process.stdout.write(\'{"type":"object"}\\n\');',
  '',
].join('\n');

export const gitSource = {
  source: 'git-subdir',
  url: REPO_URL,
  path: 'plugins/sentinel',
  ref: RELEASE_BRANCH,
};
export const marketplace = {
  name: 'acme',
  owner: { name: 'Acme' },
  metadata: { description: 'd' },
  plugins: [{ name: 'tool', source: gitSource, description: 'x', category: 'development' }],
};
export const claudePlugin = { name: 'tool', version: '1.0.0', description: 'x', keywords: ['k'] };

/** The git identity tests commit with; the release job sets the same variables. */
export const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
};

/** Helpers bound to the fixture repository at `root`. */
export function pluginFixture(root) {
  function write(relPath, content) {
    const target = join(root, relPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }

  function git(...args) {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, ...GIT_IDENTITY },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  }

  /** Writes a consistent two-skill plugin and returns the fake bundle's path. */
  function writePlugin() {
    write(
      'package.json',
      toJsonText({ name: 'p', version: '1.0.0', repository: { url: `git+${REPO_URL}` } }),
    );
    write(PATHS.claudeMarketplace, toJsonText(marketplace));
    write(PATHS.claudePlugin, toJsonText(claudePlugin));
    for (const [path, value] of Object.entries(deriveManifests(root))) {
      write(path, toJsonText(value));
    }
    for (const skill of ['one', 'two']) {
      write(`plugins/sentinel/skills/${skill}/SKILL.md`, `---\nname: ${skill}\n---\n`);
    }
    write(PATHS.schema, toJsonText({ type: 'object' }));
    write('fake-bundle.mjs', FAKE_BUNDLE);
    return join(root, 'fake-bundle.mjs');
  }

  return { write, git, writePlugin };
}
