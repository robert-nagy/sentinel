// Builds the plugin, or checks it (ADR-0006, ADR-0009).
//   node scripts/build-plugin.js                 rebuild the bundle into every skill (git-ignored),
//                                                stamp versions, write derived manifests and schema
//   node scripts/build-plugin.js --check         plugin is consistent with a fresh build of src/,
//                                                and git tracks no bundle copy (every PR)
//   node scripts/build-plugin.js --verify-fresh  in a checkout of the release branch: HEAD is a
//                                                commit of origin/main plus only the bundle
//                                                copies, and they equal a fresh build
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import {
  buildBundle,
  buildPlugin,
  checkConsistency,
  checkNoTrackedBundle,
  checkReleaseCommit,
  verifyFresh,
} from './plugin-lib.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const flag = process.argv[2];

if (flag === undefined) {
  buildPlugin(root);
  process.stdout.write('plugin built\n');
} else if (flag === '--check' || flag === '--verify-fresh') {
  const problems =
    flag === '--check'
      ? [...checkNoTrackedBundle(root), ...checkConsistency(root, buildBundle(root))]
      : [...checkReleaseCommit(root), ...verifyFresh(root)];
  if (problems.length > 0) {
    for (const problem of problems) process.stderr.write(`- ${problem}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(
      flag === '--check' ? 'plugin is consistent\n' : 'plugin bundle is fresh\n',
    );
  }
} else {
  process.stderr.write(`unknown option ${flag}; use --check or --verify-fresh\n`);
  process.exitCode = 2;
}
