/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  shouldRunMigrateDeploy,
  skipMigrateDeployMessage,
} from "../../scripts/migrate-deploy-policy.mjs";

describe("migrate deploy policy (#678)", () => {
  it("always runs migrate deploy in production, even with zero drift", () => {
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 0,
      })
    ).toBe(true);
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 2,
      })
    ).toBe(true);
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
});
