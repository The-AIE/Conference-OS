/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  productionPendingDriftMessage,
  shouldRunMigrateDeploy,
  skipMigrateDeployMessage,
} from "../../scripts/migrate-deploy-policy.mjs";

describe("migrate deploy policy (#678 / #1290)", () => {
  it("never runs migrate deploy in the production Vercel build (#1290)", () => {
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 0,
      })
    ).toBe(false);
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 2,
      })
    ).toBe(false);
  });

  it("skips migrate deploy on preview/dev when schema already matches", () => {
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "preview",
        approvedDriftCount: 0,
      })
    ).toBe(false);
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "development",
        approvedDriftCount: 0,
      })
    ).toBe(false);
  });

  it("runs migrate deploy on preview/dev when additive drift is pending", () => {
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "preview",
        approvedDriftCount: 1,
      })
    ).toBe(true);
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "development",
        approvedDriftCount: 3,
      })
    ).toBe(true);
  });

  it("explains the preview skip in build logs", () => {
    expect(skipMigrateDeployMessage("preview")).toContain("#678");
    expect(skipMigrateDeployMessage("preview")).toContain("skipping migrate deploy");
  });

  it("explains production's decoupled apply path in build logs (#1290)", () => {
    expect(skipMigrateDeployMessage("production")).toContain("#1290");
    expect(skipMigrateDeployMessage("production")).toContain(
      "production-migrate"
    );
    expect(skipMigrateDeployMessage("production")).toContain(
      "pinned to `release`"
    );
    expect(skipMigrateDeployMessage("production")).toContain("not automatic");
    expect(productionPendingDriftMessage(2)).toContain("2 pending");
    expect(productionPendingDriftMessage(2)).toMatch(/expand\/contract/i);
  });
});
