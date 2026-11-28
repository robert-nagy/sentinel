import { defineConfig } from 'vitest/config';

// E2E tests: cli.test.ts runs the built CLI in dist/ (run `npm run build` first);
// plugin-install.test.ts stages the plugin as the release branch holds it, with a fresh bundle
// from test/global-setup.js (or SENTINEL_BUNDLE).
export default defineConfig({
  test: {
    include: ['test/e2e/**/*.test.ts'],
    globalSetup: ['test/global-setup.js'],
    environment: 'node',
    testTimeout: 60_000,
  },
});
