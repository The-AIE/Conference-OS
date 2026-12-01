/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { PROD_ENDPOINT } from "../tests/fixtures/operator-identifiers.mjs";
import "../tests/fixtures/operator-identifiers.mjs";




import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseArgs,
  resolveInstallKey,
  previewBranchName,
  analyzeBuildLogs,
  assertRehearsalDatabaseIsNonprod,
  SAFETY_SIGNALS,
  main,
} from "./rehearse-install-upgrade.mjs";
import { loadInstallMap } from "./resolve-deployment-database-url.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAP = path.join(ROOT, "config", "install-database-map.json");

test("parseArgs positional install + sha", () => {
  const a = parseArgs(["ata", "abc123", "--dry-run", "--name", "probe"]);
  assert.equal(a.install, "ata");
  assert.equal(a.targetSha, "abc123");
  assert.equal(a.dryRun, true);
  assert.equal(a.name, "probe");
});

test("resolveInstallKey aliases", () => {
  const map = loadInstallMap(MAP);
  assert.equal(resolveInstallKey("ata", map), "conference-os-ata");
  assert.equal(resolveInstallKey("conference-os-demo", map), "conference-os-demo");
  assert.equal(resolveInstallKey("canonical", map), "conference-os-vercel");
  assert.throws(() => resolveInstallKey("nope", map), /Unknown install/);
});

test("previewBranchName enforces ata/ prefix", () => {
  const map = loadInstallMap(MAP);
  const ata = map.installs["conference-os-ata"];
  assert.equal(previewBranchName(ata, "upgrade-test"), "ata/upgrade-test");
  assert.equal(previewBranchName(ata, "ata/already"), "ata/already");
});

test("previewBranchName uses rehearse/ for canonical", () => {
  const map = loadInstallMap(MAP);
  const can = map.installs["conference-os-vercel"];
  assert.equal(previewBranchName(can, "foo"), "rehearse/foo");
});

test("analyzeBuildLogs passes on known safety lines", () => {
  const log = `
✓ [database-env-isolation] Non-production environments are not targeting a protected Production host.
[schema] Checking preview database drift on ep-example.
[schema] Scanned 86 migration(s); no destructive SQL.
[schema] Database already matches prisma/schema.prisma.
`;
  const r = analyzeBuildLogs(log);
  assert.equal(r.pass, true);
  assert.equal(r.signals.databaseEnvIsolation, "pass");
  assert.equal(r.signals.schemaNoDestructive, "pass");
  assert.equal(r.signals.schemaDrift, "pass");
});

test("analyzeBuildLogs fails on destructive schema refusal", () => {
  const log = `
✓ [database-env-isolation] Non-production environments are not targeting a protected Production host.
[schema] Refusing non-additive or unknown schema drift. Rejected statement(s):
`;
  const r = analyzeBuildLogs(log);
  assert.equal(r.pass, false);
  assert.equal(r.signals.schemaNoDestructive, "fail");
});

test("analyzeBuildLogs missing signals is not a pass", () => {
  const r = analyzeBuildLogs("build started\nbuild finished\n");
  assert.equal(r.pass, false);
  assert.equal(r.signals.databaseEnvIsolation, "missing");
});

test("assertRehearsalDatabaseIsNonprod refuses protected host", () => {
  const bad =
    `postgresql://u:p@${PROD_ENDPOINT}-pooler.us-east-1.aws.neon.tech/db`;
  const good =
    "postgresql://u:p@ep-example-nonprod-pooler.us-east-1.aws.neon.tech/db";
  assert.equal(assertRehearsalDatabaseIsNonprod(bad).ok, false);
  assert.equal(assertRehearsalDatabaseIsNonprod(good).ok, true);
  assert.ok(SAFETY_SIGNALS.databaseEnvIsolation.id);
});

test("main --logs-only uses analysis", async () => {
  const code = await main(["ata", "deadbeef", "--logs-only", "https://x.vercel.app"], {
    fetchLogs: () => `
✓ [database-env-isolation] Non-production environments are not targeting a protected Production host.
[schema] Scanned 1 migration(s); no destructive SQL.
[schema] Database already matches prisma/schema.prisma.
`,
  });
  assert.equal(code, 0);
});

test("main dry-run prints plan without deploying", async () => {
  const code = await main(["ata", "abc123", "--dry-run", "--name", "unit-test"], {
    loadMap: () => loadInstallMap(MAP),
    resolveDb: () => ({
      databaseUrl:
        "postgresql://u:p@ep-example-nonprod-pooler.us-east-1.aws.neon.tech/db",
      host: "ep-example-nonprod-pooler.us-east-1.aws.neon.tech",
    }),
  });
  assert.equal(code, 0);
});
