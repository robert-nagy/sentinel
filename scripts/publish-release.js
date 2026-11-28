// Publishes a release (ADR-0010). Run by release.yml on `main` once the version PR has merged:
//   1. builds the plugin from HEAD and checks it;
//   2. commits HEAD's tree plus the bundle in every skill folder to the `release` branch,
//      as a fast-forward (never a force-push);
//   3. creates the GitHub Release, which creates the tag vX.Y.Z on that commit.
// Does nothing when vX.Y.Z already exists, so it is safe on every push to `main`. The flow and
// its refusals are in scripts/publish-lib.js.
//   node scripts/publish-release.js [--publish]   without --publish it builds the release commit
//                                                 and pushes nothing
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { publishOptions, publishRelease } from './publish-lib.js';

const root = fileURLToPath(new URL('..', import.meta.url));

function createRelease({ tag, commit, notes }) {
  execFileSync(
    'gh',
    ['release', 'create', tag, '--target', commit, '--title', tag, '--notes', notes],
    { cwd: root, stdio: 'inherit' },
  );
}

function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

let options;
try {
  options = publishOptions(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(2);
}

try {
  const { released, commit } = publishRelease(root, {
    ...options,
    createRelease,
    log: (message) => process.stdout.write(`${message}\n`),
  });
  output('released', released);
  if (commit !== undefined) output('commit', commit);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
