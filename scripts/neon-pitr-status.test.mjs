/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_MIN_PROD_HOURS,
  evaluateProject,
  formatHours,
  hoursFromSeconds,
  parseArgs,
  buildReport,
  FREE_PLAN_MAX_HOURS,
} from "./neon-pitr-status.mjs";

test("parseArgs defaults and overrides", () => {
  assert.equal(parseArgs([]).minHours, DEFAULT_MIN_PROD_HOURS);
  assert.equal(parseArgs(["--min-hours", "48"]).minHours, 48);
  assert.equal(parseArgs(["--min-hours=6"]).minHours, 6);
  assert.equal(parseArgs(["--json"]).json, true);
  assert.throws(() => parseArgs(["--min-hours", "nope"]), /non-negative/);
});

test("hoursFromSeconds and formatHours", () => {
  assert.equal(hoursFromSeconds(21600), 6);
  assert.equal(hoursFromSeconds(604800), 168);
  assert.equal(hoursFromSeconds(null), null);
  assert.equal(formatHours(6), "6h");
  assert.match(formatHours(168), /7d/);
});

test("production free plan with 6h fails the 7d gate", () => {
  const result = evaluateProject(
    {
      role: "production",
      historyRetentionSeconds: 21600,
      subscriptionType: "free_v3",
    },
    { minHours: DEFAULT_MIN_PROD_HOURS },
  );
  assert.equal(result.ready, false);
  assert.equal(result.hours, FREE_PLAN_MAX_HOURS);
  assert.ok(result.issues.some((i) => /below required/i.test(i)));
  assert.ok(result.issues.some((i) => /upgrade/i.test(i)));
});

test("production Launch plan with 7d history passes", () => {
  const result = evaluateProject(
    {
      role: "production",
      historyRetentionSeconds: 604800,
      subscriptionType: "launch",
    },
    { minHours: DEFAULT_MIN_PROD_HOURS },
  );
  assert.equal(result.ready, true);
  assert.deepEqual(result.issues, []);
});

test("nonprod short retention does not fail its own row", () => {
  const result = evaluateProject(
    {
      role: "nonprod",
      historyRetentionSeconds: 21600,
      subscriptionType: "free_v3",
    },
    { minHours: DEFAULT_MIN_PROD_HOURS },
  );
  assert.equal(result.ready, true);
});

test("buildReport ready only when production passes", () => {
  const report = buildReport(
    [
      {
        id: "prod",
        role: "production",
        name: "prod",
        historyRetentionSeconds: 21600,
        subscriptionType: "free_v3",
      },
      {
        id: "np",
        role: "nonprod",
        name: "np",
        historyRetentionSeconds: 21600,
        subscriptionType: "free_v3",
      },
    ],
    { minHours: DEFAULT_MIN_PROD_HOURS },
  );
  assert.equal(report.ready, false);
  assert.equal(report.projects.length, 2);

  const ok = buildReport(
    [
      {
        id: "prod",
        role: "production",
        name: "prod",
        historyRetentionSeconds: 604800,
        subscriptionType: "scale",
      },
    ],
    { minHours: DEFAULT_MIN_PROD_HOURS },
  );
  assert.equal(ok.ready, true);
});
