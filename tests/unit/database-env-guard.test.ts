/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for scripts/database-env-guard.mjs (#1470).
 *
 * Pins the fail-closed host resolution: query `host=` / `hostaddr=` /
 * `options=endpoint=` cannot hide Production, authority vs driver
 * disagreement is refused, unknown hosts are refused, and demo
 * production (pinBranch: null) is refused.
 */

import { describe, expect, it } from "vitest";
import {
  PRODUCTION_DATABASE_HOST_MARKER,
  assertBuildDatabaseIsolation,
  extractDatabaseConnectionTargets,
  extractDatabaseHostname,
  isProductionDatabaseHost,
  validateNonProductionDatabaseIsolation,
} from "../../scripts/database-env-guard.mjs";

const PROD = `postgresql://u:p@${PRODUCTION_DATABASE_HOST_MARKER}-pooler.us-east-1.aws.neon.tech/db?sslmode=require`;
const NONPROD =
  "postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-1.aws.neon.tech/db?sslmode=require";
const ISSUE_BYPASS =
  "postgresql://u:p@safe.example/db?host=ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech";
const LOCALHOST_HOST_BYPASS = `postgresql://u:p@localhost/db?host=${PRODUCTION_DATABASE_HOST_MARKER}-pooler.us-east-1.aws.neon.tech`;
const HOSTADDR_BYPASS = "postgresql://u:p@safe.example/db?hostaddr=203.0.113.10";
const OPTIONS_ENDPOINT_BYPASS =
  "postgresql://u:p@safe.example/db?options=endpoint%3Dep-noisy-wildflower-amb4t05z";
const UNKNOWN_HOST =
  "postgresql://u:p@ep-brand-new-unlisted-zzzzzzzz.us-east-1.aws.neon.tech/db?sslmode=require";
const DEMO_PROD =
  "postgresql://u:p@ep-divine-mud-aub01pjx-pooler.us-east-1.aws.neon.tech/db?sslmode=require";
const DISAGREE_UNKNOWN =
  "postgresql://u:p@safe.example/db?host=other.example";
const LOCAL = "postgresql://u:p@localhost:5432/conference_os";
const LOOPBACK = "postgresql://u:p@127.0.0.1:5432/conference_os";
const CNAME = "postgresql://u:p@db.internal.example/neondb?sslmode=require";

describe("database-env-guard driver host resolution (#1470)", () => {
  it("extractDatabaseHostname follows pg-connection-string host= precedence", () => {
    expect(extractDatabaseHostname(ISSUE_BYPASS)).toBe(
      "ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech",
    );
    expect(extractDatabaseHostname(PROD)).toBe(
      `${PRODUCTION_DATABASE_HOST_MARKER}-pooler.us-east-1.aws.neon.tech`,
    );
    expect(extractDatabaseHostname("not-a-url")).toBeNull();
  });

  it("collects hostaddr and options=endpoint= as connection targets", () => {
    const hostaddr = extractDatabaseConnectionTargets(HOSTADDR_BYPASS);
    expect(hostaddr?.authorityHost).toBe("safe.example");
    expect(hostaddr?.driverHost).toBe("safe.example");
    expect(hostaddr?.hostaddr).toBe("203.0.113.10");

    const options = extractDatabaseConnectionTargets(OPTIONS_ENDPOINT_BYPASS);
    expect(options?.authorityHost).toBe("safe.example");
    expect(options?.neonEndpoints).toEqual(["ep-noisy-wildflower-amb4t05z"]);
  });
});

describe("database-env-guard fail-closed (#1470)", () => {
  it("refuses the issue ?host= production bypass", () => {
    expect(isProductionDatabaseHost(ISSUE_BYPASS)).toBe(true);
  });

  it("refuses localhost authority with ?host= production", () => {
    expect(isProductionDatabaseHost(LOCALHOST_HOST_BYPASS)).toBe(true);
  });

  it("refuses hostaddr= pointing at a non-loopback IP", () => {
    expect(isProductionDatabaseHost(HOSTADDR_BYPASS)).toBe(true);
  });

  it("refuses options=endpoint= production selector", () => {
    expect(isProductionDatabaseHost(OPTIONS_ENDPOINT_BYPASS)).toBe(true);
  });

  it("refuses when URL-authority host and driver host disagree", () => {
    expect(isProductionDatabaseHost(DISAGREE_UNKNOWN)).toBe(true);
  });

  it("refuses an unrecognized Neon host (fail closed)", () => {
    expect(isProductionDatabaseHost(UNKNOWN_HOST)).toBe(true);
  });

  it("refuses a CNAME / proxy host that is not on the safe allowlist", () => {
    expect(isProductionDatabaseHost(CNAME)).toBe(true);
  });

  it("refuses demo production even though pinBranch is null", () => {
    expect(isProductionDatabaseHost(DEMO_PROD)).toBe(true);
  });

  it("still allows loopback and documented nonprod", () => {
    expect(isProductionDatabaseHost(LOCAL)).toBe(false);
    expect(isProductionDatabaseHost(LOOPBACK)).toBe(false);
    expect(isProductionDatabaseHost(NONPROD)).toBe(false);
    expect(isProductionDatabaseHost(undefined)).toBe(false);
    expect(isProductionDatabaseHost("not-a-url")).toBe(false);
  });

  it("preview isolation refuses the ?host= bypass", () => {
    expect(
      validateNonProductionDatabaseIsolation(ISSUE_BYPASS, {
        vercelEnv: "preview",
      }),
    ).toMatch(/Production Neon host/);
  });

  it("preview isolation refuses demo production", () => {
    expect(
      validateNonProductionDatabaseIsolation(DEMO_PROD, {
        vercelEnv: "preview",
      }),
    ).toMatch(/Production Neon host/);
  });

  it("preview isolation still allows documented nonprod", () => {
    expect(
      validateNonProductionDatabaseIsolation(NONPROD, {
        vercelEnv: "preview",
      }),
    ).toBeNull();
    expect(() =>
      assertBuildDatabaseIsolation(NONPROD, "preview", {}),
    ).not.toThrow();
  });
});

const PREVIEW_BRANCH =
  "postgresql://u:p@ep-pr-fix-1470-ephemeral.us-east-1.aws.neon.tech/neondb?sslmode=require";

describe("database-env-guard build-isolation mode (#1470 round 2)", () => {
  it("isProductionDatabaseHost is true in strict mode for a preview/<branch>-style endpoint that is not ep-little-sound-avxpucoh", () => {
    expect(PREVIEW_BRANCH.includes("ep-little-sound-avxpucoh")).toBe(false);
    expect(isProductionDatabaseHost(PREVIEW_BRANCH)).toBe(true);
    expect(
      isProductionDatabaseHost(PREVIEW_BRANCH, { requireProvenSafe: true }),
    ).toBe(true);
  });

  it("isProductionDatabaseHost is false in build-isolation mode for that same preview-branch endpoint", () => {
    expect(
      isProductionDatabaseHost(PREVIEW_BRANCH, { requireProvenSafe: false }),
    ).toBe(false);
  });

  it("build isolation still refuses production fingerprints, host= disagreement, and demo production", () => {
    expect(
      isProductionDatabaseHost(PROD, { requireProvenSafe: false }),
    ).toBe(true);
    expect(
      isProductionDatabaseHost(ISSUE_BYPASS, { requireProvenSafe: false }),
    ).toBe(true);
    expect(
      isProductionDatabaseHost(DEMO_PROD, { requireProvenSafe: false }),
    ).toBe(true);
    expect(
      isProductionDatabaseHost(DISAGREE_UNKNOWN, { requireProvenSafe: false }),
    ).toBe(true);
  });

  it("allows a legitimate Neon preview-branch endpoint on the build-isolation path", () => {
    expect(
      validateNonProductionDatabaseIsolation(PREVIEW_BRANCH, {
        vercelEnv: "preview",
      }),
    ).toBeNull();
    expect(() =>
      assertBuildDatabaseIsolation(PREVIEW_BRANCH, "preview", {}),
    ).not.toThrow();
  });
});
