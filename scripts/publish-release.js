// Publishes a release (ADR-0009). Run by release.yml on `main` once the version PR has merged:
//   1. builds the plugin from HEAD and checks it;
//   2. commits HEAD's tree plus the bundle in every skill folder to the `release` branch,
//      as a fast-forward (never a force-push);
//   3. creates the GitHub Release, which creates the tag vX.Y.Z on that commit.
// Does nothing when vX.Y.Z already exists, so it is safe on every push to `main`.
//   node scripts/publish-release.js [--dry-run]   --dry-run builds the commit and pushes nothing
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import {
  RELEASE_BRANCH,
  buildPlugin,
  checkConsistency,
  checkNoTrackedBundle,
  readJson,
  releaseCommit,
  releaseTree,
} from './plugin-lib.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const dryRun = process.argv.includes('--dry-run');

const run = (cmd, args, env = process.env) =>
  execFileSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
const git = (...args) => run('git', args);

function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

/** The `## X.Y.Z` section of CHANGELOG.md, without its heading. */
function releaseNotes(version) {
  const text = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const start = text.indexOf(`\n## ${version}\n`);
  if (start === -1) return `Release v${version}.`;
  const body = text.slice(start + `\n## ${version}\n`.length);
  const next = body.search(/\n## /);
  return (next === -1 ? body : body.slice(0, next)).trim();
}

const { version } = readJson(root, 'package.json');
const tag = `v${version}`;

if (git('ls-remote', '--tags', 'origin', `refs/tags/${tag}`) !== '') {
  process.stdout.write(`${tag} is already released; nothing to do\n`);
  output('released', '');
  process.exit(0);
}

const problems = checkNoTrackedBundle(root);
const bundle = buildPlugin(root);
problems.push(...checkConsistency(root, bundle));
// buildPlugin must not have changed a tracked file: the version PR already stamped everything.
const dirty = git('status', '--porcelain', '--untracked-files=no');
if (dirty !== '') problems.push(`building the plugin changed tracked files:\n${dirty}`);
if (problems.length > 0) {
  for (const problem of problems) process.stderr.write(`- ${problem}\n`);
  process.exit(1);
}

const mainCommit = git('rev-parse', 'HEAD');
let releaseHead;
const remote = git('ls-remote', '--heads', 'origin', `refs/heads/${RELEASE_BRANCH}`);
if (remote !== '') {
  git('fetch', '--no-tags', 'origin', `refs/heads/${RELEASE_BRANCH}`);
  releaseHead = git('rev-parse', 'FETCH_HEAD');
}

const tree = releaseTree(root, mainCommit, bundle);
const commit = releaseCommit(root, {
  tree,
  mainCommit,
  releaseHead,
  message: `release ${tag}\n\nBuilt from ${mainCommit} by scripts/publish-release.js (ADR-0009).`,
});
process.stdout.write(`release commit ${commit} (tree ${tree}) for ${tag}\n`);

if (dryRun) {
  process.stdout.write('dry run: nothing pushed\n');
  process.exit(0);
}

// A plain push: it fails unless the commit fast-forwards the branch.
git('push', 'origin', `${commit}:refs/heads/${RELEASE_BRANCH}`);
run('gh', [
  'release',
  'create',
  tag,
  '--target',
  commit,
  '--title',
  tag,
  '--notes',
  releaseNotes(version),
]);
process.stdout.write(`released ${tag} at ${commit}\n`);
output('released', tag);
output('commit', commit);
