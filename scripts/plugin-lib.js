// Logic behind scripts/build-plugin.js and scripts/publish-lib.js: derives the generated
// manifests from the hand-written Claude Code ones, checks that the plugin is consistent, and
// builds the release commit (ADR-0006, ADR-0010).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';

export const PLUGIN_DIR = 'plugins/sentinel';
export const BUNDLE_NAME = 'sentinel.mjs';
export const BUNDLE_BUILD_PATH = `dist-bundle/${BUNDLE_NAME}`;
/** Pathspec of the bundle copies; `main` must track none of them (ADR-0010). */
export const BUNDLE_GLOB = `plugins/*/skills/*/scripts/${BUNDLE_NAME}`;
/** The branch that holds released plugins, bundle included; the catalogs point at it. */
export const RELEASE_BRANCH = 'release';

export const PATHS = {
  claudeMarketplace: '.claude-plugin/marketplace.json',
  claudePlugin: `${PLUGIN_DIR}/.claude-plugin/plugin.json`,
  agentPlugin: `${PLUGIN_DIR}/plugin.json`,
  codexMarketplace: '.agents/plugins/marketplace.json',
  cursorMarketplace: '.cursor-plugin/marketplace.json',
  schema: 'schema/config.json',
};

export function readJson(root, relPath) {
  return JSON.parse(readFileSync(join(root, relPath), 'utf8'));
}

export function toJsonText(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function git(root, args, options = {}) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  }).trim();
}

/** `https://github.com/o/r.git` from package.json's `repository`, without a `git+` prefix. */
export function repositoryUrl(pkg) {
  const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  if (typeof url !== 'string' || url === '') throw new Error('package.json has no repository url');
  return url.replace(/^git\+/, '');
}

/**
 * The plugin's folder relative to the repository root, from a Claude catalog source: a
 * relative path, or a `git-subdir` source that points at this repository.
 */
export function sourcePath(source) {
  const path = typeof source === 'string' ? source : source?.path;
  if (typeof path !== 'string')
    throw new Error(`unsupported plugin source ${JSON.stringify(source)}`);
  return path.replace(/^\.\//, '');
}

/** Agent Plugins 1.0 root manifest (VS Code / Copilot, Codex, Cursor). */
export function deriveAgentPlugin(claudePlugin) {
  const { name, version, description, author, homepage, repository, license, keywords } =
    claudePlugin;
  return {
    name,
    version,
    description,
    author,
    homepage,
    repository,
    license,
    keywords,
    skills: './skills/',
  };
}

/** Codex catalog: the same git source as Claude's, or a local path. */
export function deriveCodexMarketplace(marketplace) {
  return {
    name: marketplace.name,
    interface: { displayName: marketplace.name },
    plugins: marketplace.plugins.map((entry) => ({
      name: entry.name,
      source:
        typeof entry.source === 'string'
          ? { source: 'local', path: entry.source }
          : {
              source: 'git-subdir',
              url: entry.source.url,
              path: `./${sourcePath(entry.source)}`,
              ...(entry.source.ref === undefined ? {} : { ref: entry.source.ref }),
            },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: entry.category ?? 'development',
    })),
  };
}

/**
 * Cursor catalog. Cursor's git source types are unverified, so it keeps a relative path; a
 * team marketplace imports the repository at the `release` branch (ADR-0010).
 */
export function deriveCursorMarketplace(marketplace) {
  return {
    name: marketplace.name,
    owner: marketplace.owner,
    metadata: marketplace.metadata,
    plugins: marketplace.plugins.map((entry) => ({
      name: entry.name,
      source: sourcePath(entry.source),
      description: entry.description,
    })),
  };
}

/** The generated manifests as `{ path: object }`, from the hand-written sources on disk. */
export function deriveManifests(root) {
  const marketplace = readJson(root, PATHS.claudeMarketplace);
  const claudePlugin = readJson(root, PATHS.claudePlugin);
  return {
    [PATHS.agentPlugin]: deriveAgentPlugin(claudePlugin),
    [PATHS.codexMarketplace]: deriveCodexMarketplace(marketplace),
    [PATHS.cursorMarketplace]: deriveCursorMarketplace(marketplace),
  };
}

export function skillDirs(root) {
  const dir = join(root, PLUGIN_DIR, 'skills');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${PLUGIN_DIR}/skills/${entry.name}`)
    .sort();
}

function runBundle(root, bundlePath, args) {
  return execFileSync(process.execPath, [bundlePath, ...args], {
    encoding: 'utf8',
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
  });
}

/**
 * Consistency of the plugin's hand-written and derived files, checked against `bundlePath`
 * (an absolute path, normally a fresh build). Returns a list of problems (empty when fine).
 */
export function checkConsistency(root, bundlePath) {
  const problems = [];
  const pkg = readJson(root, 'package.json');
  const claudePlugin = readJson(root, PATHS.claudePlugin);
  const marketplace = readJson(root, PATHS.claudeMarketplace);

  if (claudePlugin.version !== pkg.version) {
    problems.push(
      `${PATHS.claudePlugin} version ${String(claudePlugin.version)} differs from package.json ${pkg.version}`,
    );
  }
  // Installs must come from the release branch: only it holds the bundle (ADR-0010).
  const expected = {
    source: 'git-subdir',
    url: repositoryUrl(pkg),
    path: PLUGIN_DIR,
    ref: RELEASE_BRANCH,
  };
  let unreadable = false;
  for (const entry of marketplace.plugins) {
    const label = `${PATHS.claudeMarketplace}: plugin "${entry.name}"`;
    let path;
    try {
      path = sourcePath(entry.source);
    } catch (error) {
      problems.push(`${label}: ${error.message}`);
      unreadable = true;
      continue;
    }
    if (typeof entry.source === 'string') {
      problems.push(
        `${label} source is ${JSON.stringify(entry.source)}, expected a git-subdir source of the ${RELEASE_BRANCH} branch`,
      );
    } else {
      for (const key of Object.keys(entry.source)) {
        // A `sha`, for one, would pin installs to a commit other than the branch's head.
        if (!Object.hasOwn(expected, key)) problems.push(`${label} source.${key} is not allowed`);
      }
      for (const [key, value] of Object.entries(expected)) {
        if (entry.source[key] !== value) {
          problems.push(
            `${label} source.${key} is ${JSON.stringify(entry.source[key])}, expected ${JSON.stringify(value)}`,
          );
        }
      }
    }
    if (!existsSync(join(root, path, '.claude-plugin/plugin.json'))) {
      problems.push(`${label} has no plugin.json at ${path}`);
    }
  }
  // The other catalogs are derived from these sources, so stop when one cannot be read.
  if (unreadable) return problems;

  for (const [path, expected] of Object.entries(deriveManifests(root))) {
    if (!existsSync(join(root, path))) {
      problems.push(`${path} is missing; run npm run build:plugin`);
    } else if (JSON.stringify(readJson(root, path)) !== JSON.stringify(expected)) {
      problems.push(
        `${path} does not match what the Claude manifests derive; run npm run build:plugin`,
      );
    }
  }

  const skills = skillDirs(root);
  if (skills.length === 0) problems.push(`${PLUGIN_DIR}/skills has no skills`);
  for (const dir of skills) {
    if (!existsSync(join(root, dir, 'SKILL.md'))) problems.push(`${dir}/SKILL.md is missing`);
  }

  try {
    const reported = runBundle(root, bundlePath, ['--version']).trim();
    if (reported !== pkg.version) {
      problems.push(`the bundle reports version ${reported}, package.json says ${pkg.version}`);
    }
    if (existsSync(join(root, PATHS.schema))) {
      const schema = JSON.parse(runBundle(root, bundlePath, ['config', 'schema']));
      if (JSON.stringify(schema) !== JSON.stringify(readJson(root, PATHS.schema))) {
        problems.push(`${PATHS.schema} does not match the bundle; run npm run build:plugin`);
      }
    } else {
      problems.push(`${PATHS.schema} is missing; run npm run build:plugin`);
    }
  } catch (error) {
    problems.push(
      `the bundle does not run: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return problems;
}

/** Bundle copies git tracks under `root`; `main` must track none (ADR-0010). */
export function trackedBundles(root) {
  const out = git(root, ['ls-files', '-z', '--', BUNDLE_GLOB]);
  return out.split('\0').filter((path) => path !== '');
}

/** Problems for `main` and pull requests: tracked bundle copies, one line each. */
export function checkNoTrackedBundle(root) {
  return trackedBundles(root).map(
    (path) =>
      `${path} is tracked: pull requests must not add the generated bundle; the release job builds it (ADR-0010). Run git rm --cached ${path}`,
  );
}

/** Builds `dist-bundle/sentinel.mjs` from `src/` with tsup and returns its absolute path. */
export function buildBundle(root) {
  execFileSync('npx', ['tsup', '--config', 'tsup.bundle.config.ts'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
    shell: process.platform === 'win32',
  });
  return join(root, BUNDLE_BUILD_PATH);
}

function writeIfChanged(root, relPath, text) {
  const target = join(root, relPath);
  let current;
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    current = undefined;
  }
  if (current === text) return;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text, 'utf8');
}

/**
 * Rebuilds the bundle, copies it into every skill (git-ignored on `main`), stamps versions and
 * writes derived files. Returns the bundle's absolute path.
 */
export function buildPlugin(root) {
  const bundlePath = buildBundle(root);
  const bundle = readFileSync(bundlePath);
  const version = readJson(root, 'package.json').version;

  // Stamp the version without reformatting the hand-written file.
  const claudeText = readFileSync(join(root, PATHS.claudePlugin), 'utf8');
  const stamped = claudeText.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${version}"`);
  if (stamped !== claudeText) writeFileSync(join(root, PATHS.claudePlugin), stamped, 'utf8');

  for (const dir of skillDirs(root)) {
    const target = join(root, dir, 'scripts', BUNDLE_NAME);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bundle);
  }
  for (const [path, value] of Object.entries(deriveManifests(root))) {
    writeIfChanged(root, path, toJsonText(value));
  }
  const schema = runBundle(root, bundlePath, ['config', 'schema']);
  writeIfChanged(root, PATHS.schema, toJsonText(JSON.parse(schema)));
  return bundlePath;
}

/**
 * For a checkout of the `release` branch: rebuilds from its `src/` and returns the problems
 * found, including every bundle copy that is missing or differs from the fresh build.
 */
export function verifyFresh(root, { build = buildBundle } = {}) {
  const fresh = build(root);
  const problems = checkConsistency(root, fresh);
  const digest = sha256(readFileSync(fresh));
  for (const dir of skillDirs(root)) {
    const committed = join(root, dir, 'scripts', BUNDLE_NAME);
    if (!existsSync(committed)) {
      problems.push(`${dir}/scripts/${BUNDLE_NAME} is missing`);
    } else if (sha256(readFileSync(committed)) !== digest) {
      problems.push(
        `${dir}/scripts/${BUNDLE_NAME} is stale: it does not match a fresh build of src/`,
      );
    }
  }
  return problems;
}

/**
 * The tree of the release commit: `commit`'s tree plus `bundle` (a file path) at
 * `scripts/sentinel.mjs` in every skill folder of that tree. Written with a throwaway index,
 * so the working tree and the real index are untouched. Returns the tree id.
 */
export function releaseTree(root, commit, bundle) {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel-release-'));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
  try {
    git(root, ['read-tree', commit], { env });
    const blob = git(root, ['hash-object', '-w', '--', bundle]);
    const skills = git(root, ['ls-tree', '-d', '--name-only', `${commit}:${PLUGIN_DIR}/skills`])
      .split('\n')
      .filter((name) => name !== '');
    for (const skill of skills) {
      const path = `${PLUGIN_DIR}/skills/${skill}/scripts/${BUNDLE_NAME}`;
      git(root, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], { env });
    }
    return git(root, ['write-tree'], { env });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function isAncestor(root, ancestor, commit) {
  try {
    git(root, ['merge-base', '--is-ancestor', ancestor, commit]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The `main` commit `commit` on the release branch was built from: `commit` itself while it is
 * a commit of `mainRef` (the bootstrap), otherwise its last parent.
 */
export function releaseSource(root, commit, mainRef) {
  if (isAncestor(root, commit, mainRef)) return commit;
  return git(root, ['rev-list', '--parents', '-n', '1', commit]).split(' ').at(-1);
}

/**
 * Problems with where a release commit comes from: it must be built from a commit of `mainRef`
 * and differ from it only in the bundle copies. Needs the full git history.
 */
export function checkReleaseCommit(root, { commit = 'HEAD', mainRef = 'origin/main' } = {}) {
  const source = releaseSource(root, commit, mainRef);
  if (!isAncestor(root, source, mainRef)) {
    return [`${commit} was not built from a commit of ${mainRef}`];
  }
  const name = BUNDLE_NAME.replaceAll('.', '\\.');
  const bundles = new RegExp(`^${PLUGIN_DIR}/skills/[^/]+/scripts/${name}$`);
  return git(root, ['diff', '--name-only', '--no-renames', '-z', source, commit])
    .split('\0')
    .filter((path) => path !== '' && !bundles.test(path))
    .map((path) => `${path} differs from ${source}, the ${mainRef} commit it was built from`);
}

/**
 * The release commit for `tree`. Its parents make it a fast-forward of `releaseHead` (when
 * there is one) and keep `mainCommit` in its history, so the branch never needs a force-push.
 */
export function releaseCommit(root, { tree, mainCommit, releaseHead, message }) {
  const parents =
    releaseHead === undefined || isAncestor(root, releaseHead, mainCommit)
      ? [mainCommit]
      : [releaseHead, mainCommit];
  return git(root, ['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', message]);
}
