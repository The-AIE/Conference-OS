#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Stale-test-date sensor (2026-08-06, after #1080).
 *
 * `tests/unit/cfp-reviewer-claim.test.ts` issued a token with a hardcoded
 * historical `now: new Date('2026-07-23T...')`, but the action under test
 * (`claimCfpReviewerInviteAction`) verifies against the real wall clock with
 * no `now` override in its call path. The token silently expired
 * CFP_REVIEWER_INVITE_TTL_MS (14 days) after that hardcoded date, failing 4
 * tests with a generic result that had nothing to do with that day's diff.
 *
 * This scans for the same shape — a bare `now: new Date('<absolute ISO
 * date>')` field — and reports how old each one has become. Report-only: it
 * cannot know from static text whether a given file also freezes verification
 * time consistently (which makes it safe forever, see
 * cfp-reviewer-invite.test.ts / registration-verify.test.ts for the correct
 * pattern) or lets it drift against a real clock (which doesn't). A human
 * reviews the list; this makes the drift visible instead of silent.
 *
 * Usage: node scripts/check-stale-test-dates.mjs [--json] [--fail-over-days N]
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isMainModule } from './lib/is-main.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const TESTS_DIR = join(ROOT, 'tests', 'unit');

const NOW_DATE_RE =
  /\bnow:\s*new Date\(\s*['"](\d{4}-\d{2}-\d{2}T[\d:.]+Z?)['"]\s*\)/g;

/** @param {string} source @param {string} path @param {Date} referenceNow */
export function scanSource(source, path, referenceNow) {
  const findings = [];
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    NOW_DATE_RE.lastIndex = 0;
    let match;
    while ((match = NOW_DATE_RE.exec(lines[i]))) {
      const literal = match[1];
      const parsed = new Date(literal);
      if (Number.isNaN(parsed.getTime())) continue;
      const ageDays = Math.floor(
        (referenceNow.getTime() - parsed.getTime()) / 86_400_000
      );
      findings.push({ path, line: i + 1, literal, ageDays });
    }
  }
  return findings;
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...walk(full));
    else if (entry.endsWith('.test.ts') || entry.endsWith('.test.tsx'))
      out.push(full);
  }
  return out;
}

export function scanRepo(testsDir = TESTS_DIR, referenceNow = new Date()) {
  const findings = [];
  for (const file of walk(testsDir)) {
    const source = readFileSync(file, 'utf8');
    findings.push(...scanSource(source, relative(ROOT, file), referenceNow));
  }
  return findings.sort((a, b) => b.ageDays - a.ageDays);
}

function main() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const failIdx = args.indexOf('--fail-over-days');
  const failOverDays =
    failIdx >= 0 ? Number.parseInt(args[failIdx + 1], 10) : null;

  const findings = scanRepo();

  if (json) {
    console.log(JSON.stringify(findings, null, 2));
  } else if (findings.length === 0) {
    console.log('[stale-test-dates] no hardcoded `now: new Date(...)` fields found.');
  } else {
    console.log(
      `[stale-test-dates] ${findings.length} hardcoded now:new Date(...) field(s) — review for real-clock drift risk:\n`
    );
    for (const f of findings) {
      console.log(`  ${f.path}:${f.line}  ${f.literal}  (${f.ageDays}d old)`);
    }
    console.log(
      '\nSafe if the same file threads this exact value through every verify\n' +
        'call too (see tests/unit/registration-verify.test.ts). Risky if the\n' +
        'code under test can fall back to a real Date() anywhere in its call\n' +
        'path — that silently expires once real time passes the TTL.'
    );
  }

  if (failOverDays !== null && findings.some((f) => f.ageDays > failOverDays)) {
    process.exitCode = 1;
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
