// The release flow behind scripts/publish-release.js (ADR-0009).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  RELEASE_BRANCH,
  buildPlugin,
  checkConsistency,
  checkNoTrackedBundle,
  git,
  isAncestor,
  readJson,
  releaseCommit,
  releaseSource,
  releaseTree,
} from './plugin-lib.js';

/** The only branch releases are published from. */
export const MAIN_BRANCH = 'main';

/** The default logger. */
const silent = () => undefined;

/** The `## X.Y.Z` section of the changelog, without its heading. */
export function releaseNotes(changelog, version) {
  const heading = `\n## ${version}\n`;
  const start = changelog.indexOf(heading);
  if (start === -1) return `Release v${version}.`;
  const body = changelog.slice(start + heading.length);
  const next = body.search(/\n## /);
  return (next === -1 ? body : body.slice(0, next)).trim();
}

/**
 * The options in publish-release.js's arguments. Anything unknown is refused, because a typo
 * must not publish.
 */
export function publishOptions(args, env) {
  const unknown = args.find((arg) => arg !== '--dry-run');
  if (unknown !== undefined) throw new Error(`unknown option ${unknown}; use --dry-run`);
  // `npm run release --dry-run` (without `--`) sets this and does not pass the flag on.
  return { dryRun: args.includes('--dry-run') || env.npm_config_dry_run === 'true' };
}

/** Fetches `branch` from origin and returns its head, or undefined when origin has none. */
function fetchHead(root, branch) {
  const ref = `refs/heads/${branch}`;
  if (git(root, ['ls-remote', '--heads', 'origin', ref]) === '') return undefined;
  git(root, ['fetch', '--no-tags', 'origin', ref]);
  return git(root, ['rev-parse', 'FETCH_HEAD']);
}

/**
 * Publishes the checked-out commit as the release of package.json's version: builds the plugin,
 * commits the tree plus the bundle to the release branch (never with force) and calls
 * `createRelease({ tag, commit, notes })`, which must create the tag.
 *
 * Does nothing when the tag exists. Refuses a commit that is not on origin/main, or one that
 * lacks the commit the release branch was built from, so a release is never rolled back.
 * Needs the full git history. Returns `{ released: tag, commit }`, or `{ released: '' }`.
 */
export function publishRelease(
  root,
  { build = buildPlugin, createRelease, dryRun = false, log = silent },
) {
  const { version } = readJson(root, 'package.json');
  const tag = `v${version}`;
  if (git(root, ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`]) !== '') {
    log(`${tag} is already released; nothing to do`);
    return { released: '' };
  }

  const head = git(root, ['rev-parse', 'HEAD']);
  const mainHead = fetchHead(root, MAIN_BRANCH);
  if (mainHead === undefined || !isAncestor(root, head, mainHead)) {
    throw new Error(
      `${head} is not on origin/${MAIN_BRANCH}; releases are published from ${MAIN_BRANCH} only`,
    );
  }
  const releaseHead = fetchHead(root, RELEASE_BRANCH);
  if (releaseHead !== undefined) {
    const source = releaseSource(root, releaseHead, mainHead);
    if (!isAncestor(root, source, head)) {
      throw new Error(
        `${RELEASE_BRANCH} was built from ${source}, which is not in the history of ${head}; refusing to roll it back`,
      );
    }
  }

  const problems = checkNoTrackedBundle(root);
  const bundle = build(root);
  problems.push(...checkConsistency(root, bundle));
  // The build must not change a tracked file: the version PR already stamped everything.
  const dirty = git(root, ['status', '--porcelain', '--untracked-files=no']);
  if (dirty !== '') problems.push(`building the plugin changed tracked files:\n${dirty}`);
  if (problems.length > 0) {
    throw new Error(problems.map((problem) => `- ${problem}`).join('\n'));
  }

  const tree = releaseTree(root, head, bundle);
  const commit = releaseCommit(root, {
    tree,
    mainCommit: head,
    releaseHead,
    message: `release ${tag}\n\nBuilt from ${head} by scripts/publish-release.js (ADR-0009).`,
  });
  log(`release commit ${commit} (tree ${tree}) for ${tag}`);
  if (dryRun) {
    log('dry run: nothing pushed');
    return { released: '' };
  }

  // A plain push: git rejects it unless the commit fast-forwards the branch.
  git(root, ['push', 'origin', `${commit}:refs/heads/${RELEASE_BRANCH}`]);
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  createRelease({ tag, commit, notes: releaseNotes(changelog, version) });
  log(`released ${tag} at ${commit}`);
  return { released: tag, commit };
}
