/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Dependency audit gate. Replaces `npm audit --audit-level=high` so the build
 * can proceed past a small, DOCUMENTED allowlist of unfixable transitive
 * advisories while still failing on every other high/critical finding.
 *
 * Add to the allowlist ONLY when an advisory is high/critical, has no available
 * fix, and has no realistic exploit path in this app — with a justification and
 * a revisit trigger. Everything else is a hard failure.
 */
import { execSync } from 'node:child_process';

// GHSA id -> justification. Revisit each when an upstream fix ships.
export const ALLOWLIST = new Map([
  [
    'GHSA-v56q-mh7h-f735',
    'immutable@3.8.3 List 32-bit trie DoS; transitive via swagger-ui-react (client-side API-docs renderer, not a server hot path); immutable 3.x is EOL, no fix available.',
  ],
  [
    'GHSA-xvcm-6775-5m9r',
    'immutable@3.8.3 Map/Set hash-collision DoS; transitive via swagger-ui-react; no fix available.',
  ],
]);

const FAIL_SEVERITIES = new Set(['high', 'critical']);

/**
 * Pure: split an `npm audit --json` report into non-allowlisted (blocking) and
 * allowlisted high/critical advisories. Deduplicated by GHSA id.
 * @param {any} report parsed `npm audit --json` output
 * @param {Map<string,string>} allowlist
 * @returns {{ offending: Array, accepted: Array }}
 */
export function classifyAdvisories(report, allowlist = ALLOWLIST) {
  const offending = new Map();
  const accepted = new Map();
  const vulns = report?.vulnerabilities ?? {};
  for (const [name, v] of Object.entries(vulns)) {
    for (const via of v?.via ?? []) {
      if (typeof via !== 'object' || via === null) continue; // string = chained pkg name
      const severity = String(via.severity ?? '').toLowerCase();
      if (!FAIL_SEVERITIES.has(severity)) continue;
      const ghsa = (String(via.url ?? '').match(/GHSA-[0-9a-z-]+/i) ?? [])[0] ?? null;
      const key = ghsa ?? `${name}:${via.title ?? 'unknown'}`;
      const entry = { name, severity, ghsa, title: via.title ?? '', url: via.url ?? '' };
      if (ghsa && allowlist.has(ghsa)) accepted.set(key, entry);
      else offending.set(key, entry);
    }
  }
  return { offending: [...offending.values()], accepted: [...accepted.values()] };
}

function runNpmAudit() {
  try {
    return JSON.parse(execSync('npm audit --json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch (err) {
    // npm audit exits non-zero when vulnerabilities exist; JSON is still emitted.
    if (err?.stdout) return JSON.parse(err.stdout.toString());
    throw err;
  }
}

function main() {
  const { offending, accepted } = classifyAdvisories(runNpmAudit());

  if (accepted.length) {
    console.log(`Allowlisted high/critical advisories (${accepted.length}):`);
    for (const a of accepted) console.log(`  - ${a.ghsa} (${a.severity}) via ${a.name}: ${ALLOWLIST.get(a.ghsa)}`);
  }

  if (offending.length) {
    console.error(`\nDependency audit FAILED — ${offending.length} non-allowlisted high/critical advisory(ies):`);
    for (const o of offending) {
      console.error(`  - ${o.ghsa ?? '(no GHSA)'} (${o.severity}) via ${o.name}: ${o.title}`);
      if (o.url) console.error(`    ${o.url}`);
    }
    console.error(
      '\nResolve the dependency. Only if it is genuinely unfixable and low-risk, add its GHSA to ALLOWLIST in scripts/audit-check.mjs with justification.'
    );
    process.exit(1);
  }

  console.log(`\nDependency audit passed (high/critical gate; ${accepted.length} allowlisted).`);
}

// Run only when invoked directly, not when imported by the test.
if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
