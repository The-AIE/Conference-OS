/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Lane contract (tests/lanes.mjs, docs/testing-strategy.md "Lanes and
 * timing"): the nightly lane may add work, never take money, auth, or privacy
 * suites off pull requests.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
  corpusSize,
  isNightlyLane,
  LANE_ENV,
  NIGHTLY_ONLY_FILES,
  PR_PROTECTED_PATTERNS,
} from '../lanes.mjs';
import config from '../../vitest.config';

const root = path.resolve(__dirname, '../..');

// One representative per suite the PR lane must always run.
const REQUIRED_PR_SUITES = [
  'tests/unit/stripe-webhook.test.ts',
  'tests/unit/ticket-transfer.test.ts',
  'tests/unit/ticket-transfer-privacy.test.ts',
  'tests/unit/discount-usage.test.ts',
  'tests/unit/discount-money-agreement.test.ts',
  'tests/unit/ticket-inventory.test.ts',
  'tests/unit/data-subject-rights.test.ts',
  'tests/unit/data-subject-phone-unicode.test.ts',
  'tests/unit/data-subject-erasure-verification.test.ts',
  'tests/unit/authz.test.ts',
  'tests/spec/auth-matrix.spec.ts',
  'tests/unit/public-client-model-guard.test.ts',
];

describe('test lanes', () => {
  it('lists each nightly-only file once, with a reason, and only files that exist', () => {
    const files = NIGHTLY_ONLY_FILES.map(({ file }) => file);
    expect(new Set(files).size).toBe(files.length);
    for (const { file, reason } of NIGHTLY_ONLY_FILES) {
      expect(existsSync(path.join(root, file)), file).toBe(true);
      expect(file).toMatch(/^tests\/(unit\/.+\.test\.(ts|mjs)|spec\/.+\.spec\.ts)$/);
      expect(reason.trim().length, file).toBeGreaterThan(20);
    }
  });

  it('never makes a money, auth, or privacy suite nightly-only', () => {
    const protectedNightly = NIGHTLY_ONLY_FILES.map(({ file }) => file).filter((file) =>
      PR_PROTECTED_PATTERNS.some((pattern) => pattern.test(file)),
    );
    expect(protectedNightly).toEqual([]);
    for (const file of REQUIRED_PR_SUITES) {
      expect(existsSync(path.join(root, file)), file).toBe(true);
      expect(PR_PROTECTED_PATTERNS.some((pattern) => pattern.test(file)), file).toBe(true);
    }
  });

  it('excludes nightly-only files from the default vitest run and nothing protected', () => {
    const exclude = config.test?.exclude ?? [];
    for (const file of REQUIRED_PR_SUITES) expect(exclude).not.toContain(file);
    for (const { file } of NIGHTLY_ONLY_FILES) {
      expect(exclude.includes(file)).toBe(!isNightlyLane());
    }
  });

  it('keeps at least two workers so a 2-vCPU CI runner does not run serially', () => {
    expect(config.test?.maxWorkers).toBeGreaterThanOrEqual(2);
    expect(config.test?.testTimeout).toBeGreaterThanOrEqual(20_000);
  });

  it('runs the full corpus only in the nightly lane', () => {
    expect(corpusSize(4000, 768, {})).toBe(768);
    expect(corpusSize(4000, 768, { [LANE_ENV]: 'pr' })).toBe(768);
    expect(corpusSize(4000, 768, { [LANE_ENV]: 'nightly' })).toBe(4000);
    expect(corpusSize(4000, 4000, {})).toBe(4000);
    for (const [full, pr] of [[10, 0], [10, 11], [10, 1.5], [Number.NaN, 1]]) {
      expect(() => corpusSize(full, pr, {})).toThrow(/0 < pr <= full/);
    }
  });

  it('wires the nightly script and workflow to the nightly lane', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.test).toBe('vitest run');
    expect(pkg.scripts['test:nightly']).toBe(`${LANE_ENV}=nightly vitest run`);
    const workflow = load(readFileSync(path.join(root, '.github/workflows/nightly-tests.yml'), 'utf8')) as {
      on: { schedule?: Array<{ cron: string }> };
      jobs: Record<string, { if?: string; needs?: unknown; steps: Array<{ if?: string; run?: string }> }>;
    };
    expect(workflow.on.schedule?.length).toBe(1);
    const nightly = Object.values(workflow.jobs).flatMap((job) =>
      job.steps.filter((step) => (step.run ?? '').startsWith('npm run test:nightly')).map((step) => ({ job, step })),
    );
    expect(nightly).toHaveLength(1);
    // A condition or dependency could keep the scheduled run from reaching
    // the step while the schedule and the command both still exist.
    const [{ job, step }] = nightly;
    expect(job.if).toBeUndefined();
    expect(job.needs).toBeUndefined();
    expect(step.if).toBeUndefined();
  });
});
