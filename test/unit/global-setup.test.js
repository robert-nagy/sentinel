import process from 'node:process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import setup from '../global-setup.js';

describe('test global setup', () => {
  let rerun;
  const project = {
    onTestsRerun: (callback) => {
      rerun = callback;
    },
  };
  beforeEach(() => {
    rerun = undefined;
    vi.stubEnv('SENTINEL_BUNDLE', undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('builds the bundle once, and again before every watch-mode rerun', () => {
    const build = vi.fn();
    setup(project, build);
    expect(build).toHaveBeenCalledTimes(1);
    rerun();
    expect(build).toHaveBeenCalledTimes(2);
    expect(build.mock.calls[1]).toEqual(build.mock.calls[0]);
  });

  it('builds nothing when SENTINEL_BUNDLE names a prebuilt bundle', () => {
    process.env.SENTINEL_BUNDLE = '/prebuilt/sentinel.mjs';
    const build = vi.fn();
    setup(project, build);
    expect(build).not.toHaveBeenCalled();
    expect(rerun).toBeUndefined();
  });
});
