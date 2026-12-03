/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "../tests/fixtures/operator-identifiers.mjs";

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

for (const script of ["neon-pitr-status", "neon-restore-drill"]) {
  test(`${script} imports and helps without inventory, refuses execution before infrastructure`, async () => {
    const { spawnSync } = await import("node:child_process");
    for (const raw of [undefined, "{", "{}", process.env.CONFERENCEOS_DATABASE_IDENTIFIERS]) {
      const env = { PATH: "", CONFERENCEOS_DATABASE_IDENTIFIERS: raw };
      const run = (args) => spawnSync(process.execPath, args, { env, encoding: "utf8" });
      const imported = run(["--input-type=module", "-e", `await import('./scripts/${script}.mjs')`]);
      assert.equal(imported.status, 0, imported.stderr);
      const help = run([`scripts/${script}.mjs`, "--help"]);
      assert.equal(help.status, 0, help.stderr); assert.match(help.stdout, /Usage:/);
      const result = run([`scripts/${script}.mjs`, "--dry-run"]);
      if (raw === process.env.CONFERENCEOS_DATABASE_IDENTIFIERS) {
        assert.equal(result.status, script === "neon-restore-drill" ? 0 : 1);
        assert.match(result.stdout + result.stderr, script === "neon-restore-drill" ? /Dry-run OK/ : /neonctl is not available/);
      } else {
        assert.equal(result.status, 1); assert.match(result.stderr, /CONFERENCEOS_DATABASE_IDENTIFIERS/);
        assert.doesNotMatch(result.stderr, /at |neonctl|SyntaxError/);
      }
    }
  });
}
