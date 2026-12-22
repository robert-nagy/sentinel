import { appendFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export function classifyNpmAudit(report, auditFailed) {
  if (!auditFailed || report?.error) {
    return { remediation: false, packages: [] };
  }

  const counts = report?.metadata?.vulnerabilities;
  const highOrCritical = (counts?.high ?? 0) + (counts?.critical ?? 0);
  const packages = Object.entries(report?.vulnerabilities ?? {})
    .filter(([, vulnerability]) => ['high', 'critical'].includes(vulnerability.severity))
    .map(([name]) => name)
    .sort();

  return {
    remediation: highOrCritical > 0,
    packages,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , reportPath, auditOutcome, outputPath] = process.argv;
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  const result = classifyNpmAudit(report, auditOutcome === 'failure');
  await appendFile(
    outputPath,
    `remediation=${result.remediation}\npackages=${result.packages.join(', ')}\n`,
  );
}
