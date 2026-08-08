/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseArgs,
  validatePromoteInputs,
  buildPromotePlan,
  main,
} from "./promote-install.mjs";
import { loadInstallMap } from "./resolve-deployment-database-url.mjs";
import { evaluateFreezeState, FREEZE_LABEL } from "./check-freeze-window.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAP = path.join(ROOT, "config", "install-database-map.json");

test("parseArgs requires explicit dry-run for safe plan", () => {
  const a = parseArgs(["--site", "ata", "--target", "v0.1.21", "--dry-run"]);
  assert.equal(a.site, "ata");
  assert.equal(a.targetVersion, "v0.1.21");
  assert.equal(a.dryRun, true);
});

test("validatePromoteInputs refuses floating refs and non-dry-run", () => {
  const map = loadInstallMap(MAP);
  const install = map.installs["conference-os-ata"];
  const floating = validatePromoteInputs(
    { site: "ata", targetVersion: "latest", dryRun: true },
    { installKey: "conference-os-ata", install },
  );
  assert.ok(floating.some((r) => /floating|latest/i.test(r)));

  const live = validatePromoteInputs(
    { site: "ata", targetVersion: "v0.1.21", dryRun: false },
    { installKey: "conference-os-ata", install },
  );
  assert.ok(live.some((r) => /out of scope|dry-run/i.test(r)));
});

test("buildPromotePlan dry-run with clear freeze is skipped not refused", () => {
  const map = loadInstallMap(MAP);
  const install = map.installs["conference-os-ata"];
  const freeze = evaluateFreezeState([], { label: FREEZE_LABEL });
  const out = buildPromotePlan(
    { site: "ata", targetVersion: "v0.1.21", dryRun: true },
    {
      installKey: "conference-os-ata",
      install,
      freeze,
      currentPin: "abc1234",
      targetResolved: "def5678",
    },
  );
  assert.equal(out.promoteResult, "skipped");
  assert.equal(out.freezeState, "clear");
  assert.equal(out.rollbackPin, "abc1234");
  assert.equal(out.refusals.length, 0);
  assert.ok(out.plan.steps.some((s) => /pinned-install-promotion/i.test(s)));
});

test("buildPromotePlan refuses when freeze active without override", () => {
  const map = loadInstallMap(MAP);
  const install = map.installs["conference-os-ata"];
  const freeze = evaluateFreezeState(
    [{ number: 1, title: "live", url: "u" }],
    { label: FREEZE_LABEL },
  );
  const out = buildPromotePlan(
    { site: "ata", targetVersion: "v0.1.21", dryRun: true },
    { installKey: "conference-os-ata", install, freeze },
  );
  assert.equal(out.promoteResult, "refused");
  assert.ok(out.refusals.some((r) => /freeze/i.test(r)));
});

test("main without --dry-run exits 2", async () => {
  const code = await main(["--site", "ata", "--target", "v0.1.21"], {
    loadMap: () => loadInstallMap(MAP),
    listFreezeIssues: () => [],
  });
  assert.equal(code, 2);
});

test("main dry-run clear freeze exits 0", async () => {
  const code = await main(
    ["--site", "ata", "--target", "v0.1.21", "--dry-run", "--json"],
    {
      loadMap: () => loadInstallMap(MAP),
      listFreezeIssues: () => [],
    },
  );
  assert.equal(code, 0);
});
