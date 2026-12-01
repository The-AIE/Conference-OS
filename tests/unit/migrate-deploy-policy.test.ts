/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { DEV_ENDPOINT } from "../fixtures/operator-identifiers.mjs";
import { PROD_ENDPOINT, PINNED_ENDPOINT, DEMO_ENDPOINT } from "../fixtures/operator-identifiers.mjs";

import { describe, expect, it, vi } from "vitest";
import {
  evaluateMigrateDeploy,
  isCanonicalProductionDatabaseHost,
  productionPendingDriftMessage,
  PRODUCTION_DATABASE_HOST_MARKER,
  refuseProtectedProductionHostMessage,
  shouldRunMigrateDeploy,
  skipMigrateDeployMessage,
  unidentifiedProductionDatabaseWarning,
} from "../../scripts/migrate-deploy-policy.mjs";

/** Canonical shared Mercury production (docs/DEPLOYMENT.md). */
const CANONICAL_PROD_URL =
  `postgresql://u:p@${PROD_ENDPOINT}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;

/** conference-os-demo Production-scoped Neon fingerprint. */
const DEMO_PROD_HOST = `${DEMO_ENDPOINT}`;
const DEMO_PROD_URL =
  `postgresql://u:p@${DEMO_ENDPOINT}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;

const OTHER_NONPROD_URL =
  `postgresql://u:p@${DEV_ENDPOINT}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;

/** ATA install production (second default protected-host marker). */
const ATA_PROD_HOST = `${PINNED_ENDPOINT}`;
const ATA_PROD_URL =
  `postgresql://u:p@${PINNED_ENDPOINT}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;

/** Empty env so process.env.DATABASE_URL cannot leak into pure unit tests. */
const EMPTY_ENV = {};

// Host-identity cases for #1365 live in the nested describe below; this
// block keeps its original title so the test-integrity sensor can track it.
describe("migrate deploy policy (#678 / #1290)", () => {
  it("never runs migrate deploy in the production Vercel build (#1290)", () => {
    // Without a recognizable non-canonical DATABASE_URL the policy fail-closes
    // to skip (#1365). Isolates env so a local DATABASE_URL cannot flip this.
    const warn = vi.fn();
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 0,
        env: EMPTY_ENV,
        warn,
      }),
    ).toBe(false);
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 2,
        env: EMPTY_ENV,
        warn,
      }),
    ).toBe(false);
  });

  it("never runs migrate deploy against the canonical production database host (#1290 / #1365)", () => {
    expect(PRODUCTION_DATABASE_HOST_MARKER).toBe(`${PROD_ENDPOINT}`);
    expect(
      isCanonicalProductionDatabaseHost(
        `${PROD_ENDPOINT}-pooler.us-east-1.aws.neon.tech`,
      ),
    ).toBe(true);

    for (const approvedDriftCount of [0, 2, 99]) {
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount,
        databaseUrl: CANONICAL_PROD_URL,
        env: EMPTY_ENV,
      });
      expect(decision.run).toBe(false);
      expect(decision.reason).toBe("skip-canonical-production");
      expect(
        shouldRunMigrateDeploy({
          vercelEnvironment: "production",
          approvedDriftCount,
          databaseUrl: CANONICAL_PROD_URL,
          env: EMPTY_ENV,
        }),
      ).toBe(false);
    }
  });

  it("still skips production when databaseUrl is omitted and env has the canonical host (build.mjs path)", () => {
    const decision = evaluateMigrateDeploy({
      vercelEnvironment: "production",
      approvedDriftCount: 3,
      env: { DATABASE_URL: CANONICAL_PROD_URL },
    });
    expect(decision.run).toBe(false);
    expect(decision.reason).toBe("skip-canonical-production");
  });

  it("refuses the demo production host but still applies a genuinely non-protected host on production env (#1420)", () => {
    // Option A (#1420): demo's production host is refused at build time, so
    // demo migrates only through production-migrate — even with pending drift
    // and VERCEL_ENV=production.
    const demo = evaluateMigrateDeploy({
      vercelEnvironment: "production",
      approvedDriftCount: 2,
      databaseUrl: DEMO_PROD_URL,
      env: EMPTY_ENV,
      warn: vi.fn(),
    });
    expect(demo.run).toBe(false);
    expect(demo.reason).toBe("refuse-protected-production-host");
    expect(demo.protectedMarker).toBe(DEMO_PROD_HOST);
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 2,
        databaseUrl: DEMO_PROD_URL,
        env: EMPTY_ENV,
        warn: vi.fn(),
      }),
    ).toBe(false);

    // A host that is not any install's production database still applies.
    const otherHost = evaluateMigrateDeploy({
      vercelEnvironment: "production",
      approvedDriftCount: 1,
      databaseUrl: OTHER_NONPROD_URL,
      env: EMPTY_ENV,
    });
    expect(otherHost.run).toBe(true);
    expect(otherHost.reason).toBe("run");
  });

  it("skips migrate deploy on production env + non-canonical host when there is no drift", () => {
    // A non-protected production host (not any install's production database)
    // still takes the ordinary no-drift skip. Demo is refused before the
    // drift check (#1420), so it can no longer stand in for this case.
    const decision = evaluateMigrateDeploy({
      vercelEnvironment: "production",
      approvedDriftCount: 0,
      databaseUrl: OTHER_NONPROD_URL,
      env: EMPTY_ENV,
    });
    expect(decision.run).toBe(false);
    expect(decision.reason).toBe("skip-no-drift");
  });

  it("skips and warns on production env when DATABASE_URL is missing (#1365 fail-closed)", () => {
    const warn = vi.fn();
    const decision = evaluateMigrateDeploy({
      vercelEnvironment: "production",
      approvedDriftCount: 5,
      databaseUrl: null,
      env: EMPTY_ENV,
      warn,
    });
    expect(decision.run).toBe(false);
    expect(decision.reason).toBe("skip-unidentified-production-database");
    expect(decision.warning).toContain("#1365");
    expect(decision.warning).toContain(PRODUCTION_DATABASE_HOST_MARKER);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(unidentifiedProductionDatabaseWarning());

    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 5,
        databaseUrl: undefined,
        env: EMPTY_ENV,
        warn: vi.fn(),
      }),
    ).toBe(false);
  });

  it("skips and warns on production env when DATABASE_URL is malformed (#1365 fail-closed)", () => {
    const warn = vi.fn();
    const decision = evaluateMigrateDeploy({
      vercelEnvironment: "production",
      approvedDriftCount: 1,
      databaseUrl: "not-a-valid-url",
      env: EMPTY_ENV,
      warn,
    });
    expect(decision.run).toBe(false);
    expect(decision.reason).toBe("skip-unidentified-production-database");
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0][0])).toMatch(/Fail-closed|unparseable|#1365/i);
  });

  it("skips migrate deploy on preview/dev when schema already matches", () => {
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "preview",
        approvedDriftCount: 0,
      }),
    ).toBe(false);
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "development",
        approvedDriftCount: 0,
      }),
    ).toBe(false);
    expect(
      evaluateMigrateDeploy({
        vercelEnvironment: "preview",
        approvedDriftCount: 0,
      }).reason,
    ).toBe("skip-no-drift");
  });

  it("runs migrate deploy on preview/dev when additive drift is pending", () => {
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "preview",
        approvedDriftCount: 1,
      }),
    ).toBe(true);
    expect(
      shouldRunMigrateDeploy({
        vercelEnvironment: "development",
        approvedDriftCount: 3,
      }),
    ).toBe(true);
    expect(
      evaluateMigrateDeploy({
        vercelEnvironment: "preview",
        approvedDriftCount: 1,
      }).reason,
    ).toBe("run");
  });

  it("explains the preview skip in build logs", () => {
    expect(skipMigrateDeployMessage("preview")).toContain("#678");
    expect(skipMigrateDeployMessage("preview")).toContain("skipping migrate deploy");
  });

  it("explains production's decoupled apply path in build logs (#1290)", () => {
    expect(
      skipMigrateDeployMessage("production", {
        databaseUrl: CANONICAL_PROD_URL,
        env: EMPTY_ENV,
      }),
    ).toContain("#1290");
    expect(
      skipMigrateDeployMessage("production", {
        databaseUrl: CANONICAL_PROD_URL,
        env: EMPTY_ENV,
      }),
    ).toContain("production-migrate");
    expect(
      skipMigrateDeployMessage("production", {
        databaseUrl: CANONICAL_PROD_URL,
        env: EMPTY_ENV,
      }),
    ).toContain("pinned to `release`");
    expect(
      skipMigrateDeployMessage("production", {
        databaseUrl: CANONICAL_PROD_URL,
        env: EMPTY_ENV,
      }),
    ).toContain("not automatic");
    expect(productionPendingDriftMessage(2)).toContain("2 pending");
    expect(productionPendingDriftMessage(2)).toMatch(/expand\/contract/i);
  });

  it("explains fail-closed skip when production database identity is unknown (#1365)", () => {
    const msg = skipMigrateDeployMessage("production", {
      reason: "skip-unidentified-production-database",
      env: EMPTY_ENV,
    });
    expect(msg).toContain("#1365");
    expect(msg).toMatch(/Fail-closed|missing or unparseable/i);
    expect(msg).toContain(PRODUCTION_DATABASE_HOST_MARKER);
  });

  it("explains no-drift skip for non-canonical production hosts without claiming the #1290 path", () => {
    // A genuinely non-protected production host (not any install's production
    // database). Demo now resolves the refuse message (#1420), so it no longer
    // exercises the "build-time apply remains enabled" branch.
    const msg = skipMigrateDeployMessage("production", {
      databaseUrl: OTHER_NONPROD_URL,
      env: EMPTY_ENV,
    });
    expect(msg).toContain("#1365");
    expect(msg).not.toContain("production-migrate");
    expect(msg).toContain(`${DEV_ENDPOINT}`);
  });

  // The binding invariant (#1365): identity, not VERCEL_ENV, decides. A
  // preview/dev build can carry the production URL because
  // ALLOW_PRODUCTION_DATABASE_URL=1 downgrades the isolation gate to a
  // warning, so every environment must refuse the canonical host.
  describe("shared production database is never applied to, in any environment", () => {
    /** Every case must refuse; only the environment label varies. */
    const expectRefused = (environment: string) => {
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: environment,
        approvedDriftCount: 1,
        databaseUrl: CANONICAL_PROD_URL,
        env: EMPTY_ENV,
        warn: vi.fn(),
      });

      expect(decision.run).toBe(false);
      expect(decision.reason).toBe("skip-canonical-production");
    };

    // Titles are static, not generated in a loop: the test-integrity sensor
    // cannot diff dynamically registered names across revisions.
    it("refuses the canonical production host under VERCEL_ENV=production", () => {
      expectRefused("production");
    });

    it("refuses the canonical production host under VERCEL_ENV=preview", () => {
      expectRefused("preview");
    });

    it("refuses the canonical production host under VERCEL_ENV=development", () => {
      expectRefused("development");
    });

    it("refuses the canonical production host when VERCEL_ENV is empty", () => {
      expectRefused("");
    });

    it("refuses the canonical production host under an unknown VERCEL_ENV", () => {
      expectRefused("some-future-environment");
    });

    it("refuses the canonical host on the unpooled endpoint too", () => {
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: "preview",
        approvedDriftCount: 3,
        databaseUrl: CANONICAL_PROD_URL.replace("-pooler", ""),
        env: EMPTY_ENV,
        warn: vi.fn(),
      });

      expect(decision.run).toBe(false);
      expect(decision.reason).toBe("skip-canonical-production");
    });

    it("still applies on drift for non-canonical hosts outside production", () => {
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: "preview",
        approvedDriftCount: 1,
        databaseUrl: OTHER_NONPROD_URL,
        env: EMPTY_ENV,
        warn: vi.fn(),
      });

      expect(decision.run).toBe(true);
      expect(decision.reason).toBe("run");
    });

    it("does not claim zero drift when a non-production build skips for canonical-host safety", () => {
      const msg = skipMigrateDeployMessage("preview", {
        databaseUrl: CANONICAL_PROD_URL,
        env: EMPTY_ENV,
        reason: "skip-canonical-production",
      });

      expect(msg).not.toMatch(/already matches/i);
      expect(msg).toContain(PRODUCTION_DATABASE_HOST_MARKER);
      expect(msg).toContain("#1365");
    });
  });

  describe("preview/branch builds refuse any install production host (#1097)", () => {
    it("refuses a preview build against a protected install host and names the host", () => {
      const warn = vi.fn();
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: "preview",
        approvedDriftCount: 2,
        databaseUrl: ATA_PROD_URL,
        env: EMPTY_ENV,
        warn,
      });

      expect(decision.run).toBe(false);
      expect(decision.reason).toBe("refuse-protected-production-host");
      expect(decision.protectedMarker).toBe(ATA_PROD_HOST);
      expect(decision.host).toContain(ATA_PROD_HOST);
      expect(decision.warning).toContain(ATA_PROD_HOST);
      expect(decision.warning).toContain("#1097");
      expect(decision.warning).toMatch(/Fail-closed/i);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0][0]).toBe(
        refuseProtectedProductionHostMessage({
          vercelEnvironment: "preview",
          host: decision.host,
          marker: ATA_PROD_HOST,
        }),
      );
      expect(
        skipMigrateDeployMessage("preview", {
          databaseUrl: ATA_PROD_URL,
          env: EMPTY_ENV,
          reason: "refuse-protected-production-host",
        }),
      ).toContain(ATA_PROD_HOST);
    });

    it("still applies preview drift on a normal nonprod host", () => {
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: "preview",
        approvedDriftCount: 1,
        databaseUrl: OTHER_NONPROD_URL,
        env: EMPTY_ENV,
      });

      expect(decision.run).toBe(true);
      expect(decision.reason).toBe("run");
    });

    it("still skips canonical shared production build-time apply", () => {
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 4,
        databaseUrl: CANONICAL_PROD_URL,
        env: EMPTY_ENV,
      });

      expect(decision.run).toBe(false);
      expect(decision.reason).toBe("skip-canonical-production");
    });

    it("still applies another project's Production on a non-protected host with drift", () => {
      // A host that is not any install's production database. Demo is now a
      // refused install production host (#1420); OTHER_NONPROD stands in for a
      // genuinely non-protected Production-tagged deployment.
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 2,
        databaseUrl: OTHER_NONPROD_URL,
        env: EMPTY_ENV,
      });

      expect(decision.run).toBe(true);
      expect(decision.reason).toBe("run");
    });

    it("refuses ATA host under VERCEL_ENV=production with drift (protected check before non-canonical production apply)", () => {
      const warn = vi.fn();
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 3,
        databaseUrl: ATA_PROD_URL,
        env: EMPTY_ENV,
        warn,
      });

      expect(decision.run).toBe(false);
      expect(decision.reason).toBe("refuse-protected-production-host");
      expect(decision.protectedMarker).toBe(ATA_PROD_HOST);
      expect(decision.warning).toContain(ATA_PROD_HOST);
      expect(decision.warning).toMatch(/Fail-closed/i);
      expect(warn).toHaveBeenCalledOnce();
    });

    it("refuses the demo host under VERCEL_ENV=production with drift (Option A protected-host check, #1420)", () => {
      const warn = vi.fn();
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 2,
        databaseUrl: DEMO_PROD_URL,
        env: EMPTY_ENV,
        warn,
      });

      expect(decision.run).toBe(false);
      expect(decision.reason).toBe("refuse-protected-production-host");
      expect(decision.protectedMarker).toBe(DEMO_PROD_HOST);
      expect(decision.host).toContain(DEMO_PROD_HOST);
      expect(decision.warning).toContain(DEMO_PROD_HOST);
      expect(decision.warning).toMatch(/Fail-closed/i);
      expect(warn).toHaveBeenCalledOnce();
      expect(
        skipMigrateDeployMessage("production", {
          databaseUrl: DEMO_PROD_URL,
          env: EMPTY_ENV,
          reason: "refuse-protected-production-host",
        }),
      ).toContain(DEMO_PROD_HOST);
    });

    it("refuses the demo host under VERCEL_ENV=production with ZERO drift (refusal precedes the drift branch, #1420)", () => {
      // Pins that the protected-host refusal runs before the Production
      // drift branch: demo must never fall through to skip-no-drift or run.
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 0,
        databaseUrl: DEMO_PROD_URL,
        env: EMPTY_ENV,
        warn: vi.fn(),
      });

      expect(decision.run).toBe(false);
      expect(decision.reason).toBe("refuse-protected-production-host");
      expect(decision.protectedMarker).toBe(DEMO_PROD_HOST);
    });

    it("still skips the canonical production host under VERCEL_ENV=production with drift", () => {
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 4,
        databaseUrl: CANONICAL_PROD_URL,
        env: EMPTY_ENV,
      });

      expect(decision.run).toBe(false);
      expect(decision.reason).toBe("skip-canonical-production");
    });

    it("does not claim build-time apply remains enabled for the ATA production host", () => {
      const msg = skipMigrateDeployMessage("production", {
        databaseUrl: ATA_PROD_URL,
        env: EMPTY_ENV,
        reason: "refuse-protected-production-host",
      });
      expect(msg).toContain(ATA_PROD_HOST);
      expect(msg).toMatch(/Fail-closed/i);
      expect(msg).not.toMatch(/build-time apply remains enabled/i);
    });

    it("unions PROTECTED_DATABASE_HOSTS with the built-in canonical+ATA set (never replaces)", () => {
      // Codex #1405 round-3 residual A: an env override that REPLACED the
      // defaults left ATA unprotected when omitted from the var. The env
      // var may only ADD hosts; always UNION with the built-in set.
      const overrideHost = "ep-brand-new-install";
      const overrideUrl =
        "postgresql://u:p@ep-brand-new-install-pooler.us-east-1.aws.neon.tech/neondb";
      const overrideEnv = { PROTECTED_DATABASE_HOSTS: overrideHost };

      const againstOverride = evaluateMigrateDeploy({
        vercelEnvironment: "preview",
        approvedDriftCount: 1,
        databaseUrl: overrideUrl,
        env: overrideEnv,
        warn: vi.fn(),
      });
      expect(againstOverride.run).toBe(false);
      expect(againstOverride.reason).toBe("refuse-protected-production-host");
      expect(againstOverride.protectedMarker).toBe(overrideHost);
      expect(againstOverride.warning).toContain(overrideHost);

      const againstDefaultAta = evaluateMigrateDeploy({
        vercelEnvironment: "preview",
        approvedDriftCount: 1,
        databaseUrl: ATA_PROD_URL,
        env: overrideEnv,
        warn: vi.fn(),
      });
      expect(againstDefaultAta.run).toBe(false);
      expect(againstDefaultAta.reason).toBe("refuse-protected-production-host");
      expect(againstDefaultAta.protectedMarker).toBe(ATA_PROD_HOST);
    });

    it("still fails closed when production database identity is unidentifiable", () => {
      const warn = vi.fn();
      const decision = evaluateMigrateDeploy({
        vercelEnvironment: "production",
        approvedDriftCount: 3,
        databaseUrl: null,
        env: EMPTY_ENV,
        warn,
      });

      expect(decision.run).toBe(false);
      expect(decision.reason).toBe("skip-unidentified-production-database");
      expect(decision.warning).toContain("#1365");
      expect(warn).toHaveBeenCalledOnce();
    });
  });
});
