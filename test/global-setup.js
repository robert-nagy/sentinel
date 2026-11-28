// Builds the CLI bundle from src/ for the tests, so those that run skills' commands check them
// against the code in this commit (ADR-0010). SENTINEL_BUNDLE points at a prebuilt one.
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { buildBundle } from '../scripts/plugin-lib.js';

/** Vitest calls this once per process with the project; `build` is replaced in its own test. */
export default function setup(project, build = buildBundle) {
  if (process.env.SENTINEL_BUNDLE !== undefined) return;
  const root = fileURLToPath(new URL('../', import.meta.url));
  build(root);
  // Watch mode runs this setup only once, so rebuild before every rerun.
  project.onTestsRerun(() => {
    build(root);
  });
}
