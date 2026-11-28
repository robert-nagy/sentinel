// Builds the CLI bundle from src/ once per test run, so tests that run skills' commands check
// them against the code in this commit (ADR-0010). SENTINEL_BUNDLE points at a prebuilt one.
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { buildBundle } from '../scripts/plugin-lib.js';

export default function setup() {
  if (process.env.SENTINEL_BUNDLE !== undefined) return;
  buildBundle(fileURLToPath(new URL('../', import.meta.url)));
}
