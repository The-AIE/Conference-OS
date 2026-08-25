/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Dependency audit gate. Replaces `npm audit --audit-level=high`.
 *
 * Gate policy (owner decision, 2026-07-21): FAIL the build only on CRITICAL
 * advisories — the genuinely dangerous ones. HIGH and below are logged as
 * informational, not blocking. npm's advisory database adds new transitive
 * HIGH advisories constantly (immutable, fast-uri, sharp, ... appeared within
 * hours), and gating CI on HIGH blocks every deploy on churn that is often
 * unfixable (EOL transitive deps) or whose "fix" is destructive (e.g. sharp's
 * fix downgrades Next.js). Review HIGH advisories periodically out-of-band.
 *
 * ALLOWLIST is for the rare unfixable CRITICAL we consciously accept — each
 * entry must document why and a revisit trigger.
 */
import { execSync } from 'node:child_process';
import { isMainModule } from './lib/is-main.mjs';

// GHSA id -> justification. Only for CRITICAL advisories we accept. Empty today.
export const ALLOWLIST = new Map([]);

const BLOCKING_SEVERITIES = new Set(['critical']);
const INFORMATIONAL_SEVERITIES = new Set(['high']);

/**
 * Pure: split an `npm audit --json` report into blocking (non-allowlisted
 * critical), accepted (allowlisted critical), and informational (high)
 * advisories. Deduplicated by GHSA id (or name:title when no GHSA).
 * @param {any} report parsed `npm audit --json` output
 * @param {Map<string,string>} allowlist
 * @returns {{ blocking: Array, accepted: Array, informational: Array }}
 */
export function classifyAdvisories(report, allowlist = ALLOWLIST) {
  const blocking = new Map();
  const accepted = new Map();
  const informational = new Map();
  const vulns = report?.vulnerabilities ?? {};
  for (const [name, v] of Object.entries(vulns)) {
    for (const via of v?.via ?? []) {
      if (typeof via !== 'object' || via === null) continue; // string = chained pkg name
      const severity = String(via.severity ?? '').toLowerCase();
      const ghsa = (String(via.url ?? '').match(/GHSA-[0-9a-z-]+/i) ?? [])[0] ?? null;
      const key = ghsa ?? `${name}:${via.title ?? 'unknown'}`;
      const entry = { name, severity, ghsa, title: via.title ?? '', url: via.url ?? '' };
      if (BLOCKING_SEVERITIES.has(severity)) {
        if (ghsa && allowlist.has(ghsa)) accepted.set(key, entry);
        else blocking.set(key, entry);
      } else if (INFORMATIONAL_SEVERITIES.has(severity)) {
        informational.set(key, entry);
      }
    }
  }
  return {
    blocking: [...blocking.values()],
    accepted: [...accepted.values()],
    informational: [...informational.values()],
  };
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
  const { blocking, accepted, informational } = classifyAdvisories(runNpmAudit());

  if (informational.length) {
    console.log(`High advisories (informational, non-blocking) — ${informational.length}:`);
    for (const i of informational) console.log(`  - ${i.ghsa ?? '(no GHSA)'} via ${i.name}: ${i.title}`);
  }
  if (accepted.length) {
    console.log(`\nAllowlisted CRITICAL advisories (${accepted.length}):`);
    for (const a of accepted) console.log(`  - ${a.ghsa} via ${a.name}: ${ALLOWLIST.get(a.ghsa)}`);
  }

  if (blocking.length) {
    console.error(`\nDependency audit FAILED — ${blocking.length} non-allowlisted CRITICAL advisory(ies):`);
    for (const b of blocking) {
      console.error(`  - ${b.ghsa ?? '(no GHSA)'} via ${b.name}: ${b.title}`);
      if (b.url) console.error(`    ${b.url}`);
    }
    console.error(
      '\nResolve the dependency. Only if it is genuinely unfixable, add its GHSA to ALLOWLIST in scripts/audit-check.mjs with justification.'
    );
    process.exit(1);
  }

  console.log(
    `\nDependency audit passed (CRITICAL gate; ${informational.length} high informational, ${accepted.length} critical allowlisted).`
  );
}

// Run only when invoked directly, not when imported by the test.
if (isMainModule(import.meta.url)) {
  main();
}
