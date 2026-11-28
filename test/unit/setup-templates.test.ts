import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/core/config-schema.js';
import { listItems, mermaidLabel, renderReadme } from '../../src/core/readme-renderer.js';
import { ECOSYSTEMS, plannedProject } from '../../src/core/stack-analyzer.js';
import {
  renderLearnVerifyWorkflow,
  renderWorkflows,
  tierCommand,
} from '../../src/core/workflows.js';

const [tests, load] = [0, 1] as const;

/** A project that exists in the repository: its steps are not guarded like a planned one's. */
const existing = (...args: Parameters<typeof plannedProject>) => ({
  ...plannedProject(...args),
  planned: false,
});

describe('renderWorkflows', () => {
  it('puts unit, integration and e2e on push and PR, and load on its own schedule', () => {
    const files = renderWorkflows([plannedProject('node', '.', 'pnpm')], DEFAULT_CONFIG);
    const main = files[tests]?.content ?? '';
    const loadYml = files[load]?.content ?? '';
    expect(files[tests]?.path).toBe('.github/workflows/sentinel-tests.yml');
    expect(main).toContain('pull_request:');
    expect(main).toContain('branches: [main]');
    for (const tier of ['unit', 'integration', 'e2e']) expect(main).toContain(`  ${tier}:`);
    expect(main).not.toContain('  load:');
    expect(main).toContain('pnpm install --frozen-lockfile');
    expect(main).toContain('npx playwright install --with-deps');
    expect(loadYml).toContain('workflow_dispatch:');
    expect(loadYml).toContain('schedule:');
    expect(loadYml).not.toContain('pull_request');
    expect(loadYml).not.toContain('push:');
    expect(loadYml).toContain('grafana/setup-k6-action@v1');
  });

  it('uses the configured command before the ecosystem default', () => {
    const config = {
      ...DEFAULT_CONFIG,
      testing: { ...DEFAULT_CONFIG.testing, unit: 'make unit', load: null },
    };
    const project = existing('go');
    expect(tierCommand(project, 'unit', config.testing)).toBe('make unit');
    expect(tierCommand(project, 'integration', config.testing)).toBe(
      'go test -tags=integration ./...',
    );
    expect(renderWorkflows([project], config)[tests]?.content).toContain('      - run: make unit');
  });

  it('writes one job per tier and project in a monorepo, scoped to its folder', () => {
    const content =
      renderWorkflows(
        [plannedProject('node', 'apps/web'), plannedProject('python', 'services/api')],
        DEFAULT_CONFIG,
      )[tests]?.content ?? '';
    expect(content).toContain('  unit-apps-web:');
    expect(content).toContain('  unit-services-api:');
    expect(content).toContain('working-directory: services/api');
    expect(content).toContain('actions/setup-python@v5');
  });

  it('points the toolchain setup steps at a project in a subfolder', () => {
    const [main] = renderWorkflows(
      [existing('node', 'src/web', 'pnpm'), existing('go', 'svc'), existing('ruby', 'app')],
      DEFAULT_CONFIG,
    );
    const yml = main?.content ?? '';
    expect(yml).toContain('cache-dependency-path: src/web/pnpm-lock.yaml');
    expect(yml).toContain('package_json_file: src/web/package.json');
    expect(yml).toContain('go-version-file: svc/go.mod');
    expect(yml).toMatch(
      /ruby\/setup-ruby@v1\n {8}with:\n {10}bundler-cache: true\n {10}working-directory: app/,
    );
  });

  it('runs the steps of a planned project only once its manifest exists', () => {
    const [main] = renderWorkflows([plannedProject('dotnet', 'src/backend')], DEFAULT_CONFIG);
    const yml = main?.content ?? '';
    const present = "if: hashFiles('src/backend/**/*.csproj', 'src/backend/**/*.sln') != ''";
    expect(yml).toContain(
      "- if: hashFiles('src/backend/**/*.csproj', 'src/backend/**/*.sln') == ''",
    );
    expect(yml).toMatch(/- if: hashFiles[^\n]*\n {8}uses: actions\/setup-dotnet@v4/);
    expect(yml.split(present).length - 1).toBe(6);
    expect(yml).toContain('      - uses: actions/checkout@v5\n');

    const detected = { ...plannedProject('dotnet', 'src/backend'), planned: false };
    expect(renderWorkflows([detected], DEFAULT_CONFIG)[0]?.content).not.toContain('hashFiles');
  });

  it("keeps a planned step's block scalar intact under the guard", () => {
    for (const ecosystem of ECOSYSTEMS) {
      const [main] = renderWorkflows([plannedProject(ecosystem, 'app')], DEFAULT_CONFIG);
      const lines = (main?.content ?? '').split('\n');
      lines.forEach((line, index) => {
        if (line.endsWith(': |')) {
          // The key's column: past the `- ` marker when the key opens the step.
          const dash = line.trimStart().startsWith('- ') ? 2 : 0;
          const indent = line.length - line.trimStart().length + dash;
          const body = lines[index + 1] ?? '';
          expect(body.length - body.trimStart().length, `${ecosystem}: ${line}`).toBeGreaterThan(
            indent,
          );
        }
        // A step's keys sit two columns past its dash; an if: never stands on its own there.
        if (line.startsWith('        if:')) expect.fail(`${ecosystem}: stray if: after a step`);
      });
    }
  });

  it('keeps job ids unique when two paths give the same slug', () => {
    const [main] = renderWorkflows(
      [plannedProject('node', 'src/web-app'), plannedProject('go', 'src/web/app')],
      DEFAULT_CONFIG,
    );
    const ids = [
      ...(main?.content ?? '').matchAll(/^ {2}((?:unit|integration|e2e)[a-z0-9-]*):$/gm),
    ].map((m) => m[1]);
    expect(ids.length).toBe(6);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('covers every ecosystem with a setup step and four tier commands', () => {
    for (const ecosystem of ECOSYSTEMS) {
      const [main, loadFile] = renderWorkflows([existing(ecosystem)], DEFAULT_CONFIG);
      expect(main?.content, ecosystem).toContain('actions/checkout@v5');
      expect(main?.content.split('      - run:').length, ecosystem).toBeGreaterThanOrEqual(4);
      expect(loadFile?.content, ecosystem).toContain('load:');
    }
  });
});

describe('README renderer', () => {
  const answers = {
    problem: 'Teams lose track of work.',
    users: 'Managers; Engineers',
    data: 'Tasks',
    scale: '500 users',
    integrations: 'Slack, GitHub',
    journeys: '1. Create a task\n2. Close a task',
    pii: 'yes',
    regulations: 'GDPR',
  };

  it('renders the domain and both diagrams', () => {
    const readme = renderReadme({
      name: 'Tracker',
      answers,
      projects: [plannedProject('node')],
    });
    expect(readme).toContain('# Tracker');
    expect(readme).toContain('## Problem');
    expect(readme).toContain('- Create a task');
    expect(readme).toContain('## Compliance');
    expect(readme).toContain('GDPR');
    expect(readme.match(/```mermaid/g)).toHaveLength(2);
    expect(readme).toContain('flowchart LR');
    expect(readme).toContain('u0 --> system');
    expect(readme).toContain('system --> x1');
    expect(readme).toContain('flowchart TB');
    expect(readme).toContain('c0 --> store');
  });

  it('omits empty sections and falls back to generic nodes', () => {
    const readme = renderReadme({ name: 'X', answers: { problem: 'P' }, projects: [] });
    expect(readme).not.toContain('## Integrations');
    expect(readme).not.toContain('## Compliance');
    expect(readme).toContain('["Users"]');
    expect(readme).toContain('["Application"]');
  });

  it('keeps Mermaid labels safe', () => {
    expect(mermaidLabel('Admin "root" [x] (y) {z} <b> | `c`; & #')).toBe('Admin root x y z b c');
    expect(mermaidLabel('  ')).toBe('unnamed');
    expect(mermaidLabel('a'.repeat(60))).toHaveLength(40);
  });

  it('splits list answers', () => {
    expect(listItems('none')).toEqual([]);
    expect(listItems('a, b; c')).toEqual(['a', 'b', 'c']);
    expect(listItems('- one\n* two\n3) three')).toEqual(['one', 'two', 'three']);
    expect(listItems(undefined)).toEqual([]);
  });
});

describe('renderLearnVerifyWorkflow', () => {
  it('runs the base branch copy of sentinel from a checkout, never the PR head', () => {
    const text = renderLearnVerifyWorkflow('1.2.3', 'checkout');
    expect(text).toContain('pull_request_target:');
    expect(text).toMatch(/actions\/checkout@[0-9a-f]{40} # v5/);
    expect(text).toMatch(/actions\/setup-node@[0-9a-f]{40} # v5/);
    expect(text).not.toMatch(/uses: [^\s]+@v\d/);
    expect(text).not.toMatch(/ref:\s*\$\{\{\s*github\.event\.pull_request\.head/);
    expect(text).toContain('persist-credentials: false');
    // sentinel's own main carries no bundle; the released one is on the release branch.
    expect(text).toContain('          ref: release\n');
    expect(text).toContain('learn verify --pr "$PR" --sha "$HEAD_SHA"');
    expect(text).toContain('HEAD_SHA: ${{ github.event.pull_request.head.sha }}');
  });

  it('pins the commit when given one, else the release tag', () => {
    const sha = 'b'.repeat(40);
    expect(renderLearnVerifyWorkflow('1.2.3', 'release', sha)).toContain(
      `/sentinel/${sha}/plugins/`,
    );
    expect(renderLearnVerifyWorkflow('1.2.3', 'release')).toContain('/sentinel/v1.2.3/plugins/');
    expect(() => renderLearnVerifyWorkflow('1.2.3', 'release', 'main')).toThrow(/commit SHA/);
  });
});

describe("sentinel's own lesson check", () => {
  it('is the checkout variant of the generated workflow', async () => {
    const text = await readFile(
      new URL('../../.github/workflows/sentinel-lessons.yml', import.meta.url),
      'utf8',
    );
    expect(text.replace(/\r\n/g, '\n')).toBe(renderLearnVerifyWorkflow('', 'checkout'));
  });
});
