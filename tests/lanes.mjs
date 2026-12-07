/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Test lanes (docs/testing-strategy.md "Lanes and timing").
 *
 * - PR lane: `npm test`, run by CI's quality job on every pull request and
 *   every push to main.
 * - Nightly lane: `npm run test:nightly` (COS_TEST_LANE=nightly), run by
 *   .github/workflows/nightly-tests.yml. It runs everything in the PR lane,
 *   plus the files in NIGHTLY_ONLY_FILES and the full generated corpora that
 *   the PR lane samples through `corpusSize`.
 *
 * Nothing that guards money, auth, or privacy may be nightly-only. The
 * PR_PROTECTED_PATTERNS below are enforced by tests/unit/test-lanes.test.ts.
 */

export const LANE_ENV = "COS_TEST_LANE";

/** @param {Record<string, string | undefined>} [env] */
export function isNightlyLane(env = process.env) {
  return env[LANE_ENV] === "nightly";
}

/**
 * Size of a deterministic generated corpus: `full` in the nightly lane,
 * `pr` otherwise. Callers must keep their own coverage invariants valid at
 * the PR size (every shape cycle still completes) and scale thresholds from
 * the returned value instead of hard-coding the full count.
 *
 * @param {number} full
 * @param {number} pr
 * @param {Record<string, string | undefined>} [env]
 */
export function corpusSize(full, pr, env = process.env) {
  if (!(Number.isInteger(full) && Number.isInteger(pr) && pr > 0 && pr <= full)) {
    throw new Error(`corpusSize needs integers 0 < pr <= full, got full=${full} pr=${pr}`);
  }
  return isNightlyLane(env) ? full : pr;
}

/**
 * Files that run only in the nightly lane. Each entry says why it is safe
 * to leave off pull requests.
 *
 * @type {ReadonlyArray<{ file: string, reason: string }>}
 */
export const NIGHTLY_ONLY_FILES = Object.freeze([]);

/**
 * Test files whose paths match any of these may never be nightly-only:
 * payments (Stripe webhooks, checkout, refunds, discounts, inventory),
 * ticket transfer, auth and permissions, and data-subject rights/PII.
 */
export const PR_PROTECTED_PATTERNS = Object.freeze([
  /stripe/i,
  /checkout/i,
  /refund/i,
  /payment/i,
  /discount/i,
  /promo/i,
  /inventory/i,
  /transfer/i,
  /idempotency/i,
  /auth/i,
  /permission|rbac|require-admin/i,
  /data-subject|dsar|erasure|pii|privacy|consent/i,
  /public-client-model-guard/i,
  /encryption|secrets/i,
]);
