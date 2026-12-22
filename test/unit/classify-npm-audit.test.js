import { describe, expect, it } from 'vitest';
import { classifyNpmAudit } from '../../scripts/classify-npm-audit.js';

describe('classifyNpmAudit', () => {
  it('requests remediation for high and critical vulnerabilities', () => {
    const report = {
      metadata: { vulnerabilities: { high: 1, critical: 1 } },
      vulnerabilities: {
        vite: { severity: 'critical' },
        rollup: { severity: 'high' },
      },
    };

    expect(classifyNpmAudit(report, true)).toEqual({
      remediation: true,
      packages: ['rollup', 'vite'],
    });
  });

  it('does not request remediation for low or moderate vulnerabilities', () => {
    const report = {
      metadata: { vulnerabilities: { moderate: 2, high: 0, critical: 0 } },
      vulnerabilities: { example: { severity: 'moderate' } },
    };

    expect(classifyNpmAudit(report, true)).toEqual({ remediation: false, packages: [] });
  });

  it('does not request remediation when the audit passed', () => {
    const report = {
      metadata: { vulnerabilities: { high: 1, critical: 0 } },
      vulnerabilities: { vite: { severity: 'high' } },
    };

    expect(classifyNpmAudit(report, false)).toEqual({ remediation: false, packages: [] });
  });

  it('does not request remediation for registry errors', () => {
    expect(
      classifyNpmAudit(
        { error: { code: 'ECONNRESET' }, metadata: { vulnerabilities: { critical: 1 } } },
        true,
      ),
    ).toEqual({ remediation: false, packages: [] });
  });
});
