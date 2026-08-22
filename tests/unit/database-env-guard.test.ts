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

const EMPTY_AUTHORITY_PROD_FINGERPRINTS = [
  "ep-noisy-wildflower-amb4t05z",
  "ep-misty-poetry-awxezivj",
  "ep-divine-mud-aub01pjx",
] as const;
const EMPTY_AUTHORITY_SAFE =
  "postgresql://u:p@/db?host=ep-little-sound-avxpucoh.us-east-2.aws.neon.tech";
const PERCENT_ENCODED_SAFE =
  "postgresql://u:p@ep%2Dlittle%2Dsound%2Davxpucoh-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require";
const TRAILING_DOT_SAFE =
  "postgresql://u:p@ep-little-sound-avxpucoh.us-east-2.aws.neon.tech./db?host=ep-little-sound-avxpucoh.us-east-2.aws.neon.tech";
const IPV6_LOOPBACK_QUERY = "postgresql://u:p@[::1]:5432/db?host=::1";
const IPV6_LOOPBACK_AUTHORITY = "postgresql://u:p@[::1]:5432/db";
const OPTIONS_PROJECT_BYPASS =
  "postgresql:///neondb?host=ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech&options=project%3Dep-divine-mud-aub01pjx&sslmode=require";
const HOSTADDR_OVERRIDE_SAFE_AUTHORITY =
  "postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/db?hostaddr=203.0.113.42&sslmode=disable";
const PERCENT_ENCODED_DISAGREE =
  "postgresql://u:p@ep%2Dlittle%2Dsound%2Davxpucoh-pooler.us-east-2.aws.neon.tech/db?host=ep-noisy-wildflower-amb4t05z.us-east-1.aws.neon.tech";

describe("database-env-guard fail-closed (#1470 round 3)", () => {
  it("refuses empty-authority userinfo ?host= production (WHATWG/pg parse divergence) (#1470 round 3)", () => {
    for (const fingerprint of EMPTY_AUTHORITY_PROD_FINGERPRINTS) {
      const url = `postgresql://u:p@/db?host=${fingerprint}.us-east-1.aws.neon.tech`;
      expect(isProductionDatabaseHost(url)).toBe(true);
      expect(
        validateNonProductionDatabaseIsolation(url, { vercelEnv: "preview" }),
      ).toMatch(/Production Neon host/);
    }
  });

  it("empty-authority ?host= at the documented proven-safe host is allowed (#1470 round 3)", () => {
    expect(isProductionDatabaseHost(EMPTY_AUTHORITY_SAFE)).toBe(false);
    expect(
      validateNonProductionDatabaseIsolation(EMPTY_AUTHORITY_SAFE, {
        vercelEnv: "preview",
      }),
    ).toBeNull();
  });

  it("unparseable DATABASE_URL still returns null / false (historical contract) (#1470 round 3)", () => {
    expect(extractDatabaseConnectionTargets("")).toBeNull();
    expect(extractDatabaseConnectionTargets("not a url at all")).toBeNull();
    expect(extractDatabaseHostname("")).toBeNull();
    expect(extractDatabaseHostname("not a url at all")).toBeNull();
    // Absent stays not-production. Present-but-unparseable is refused
    // (#1484) — parser-null is not "safe".
    expect(isProductionDatabaseHost("")).toBe(false);
    expect(isProductionDatabaseHost("not a url at all")).toBe(true);
  });

  it("refuses a present-but-unparseable DATABASE_URL (fail closed, #1484)", () => {
    expect(isProductionDatabaseHost("not a url at all")).toBe(true);
    expect(isProductionDatabaseHost("not-a-url")).toBe(true);
    expect(isProductionDatabaseHost(undefined)).toBe(false);
    expect(isProductionDatabaseHost("")).toBe(false);
    // Whitespace-only is present-but-unparseable: fail closed (#1492).
    expect(isProductionDatabaseHost("   ")).toBe(true);
    expect(isProductionDatabaseHost("\t")).toBe(true);
    expect(isProductionDatabaseHost("\n")).toBe(true);
    expect(
      validateNonProductionDatabaseIsolation("not a url at all", {
        vercelEnv: "preview",
      }),
    ).toMatch(/Production Neon host/);
    expect(
      validateNonProductionDatabaseIsolation("", { vercelEnv: "preview" }),
    ).toBeNull();
    expect(
      validateNonProductionDatabaseIsolation(undefined, {
        vercelEnv: "preview",
      }),
    ).toBeNull();
    // Isolation keeps its own trim early-return so whitespace does not
    // red-light preview/dev builds (#1492).
    expect(
      validateNonProductionDatabaseIsolation("   ", { vercelEnv: "preview" }),
    ).toBeNull();
  });

  it("allows percent-encoded equivalent of the proven-safe host (#1470 round 3)", () => {
    expect(isProductionDatabaseHost(PERCENT_ENCODED_SAFE)).toBe(false);
    expect(
      validateNonProductionDatabaseIsolation(PERCENT_ENCODED_SAFE, {
        vercelEnv: "preview",
      }),
    ).toBeNull();
  });

  it("allows trailing-dot equivalent of the proven-safe host (#1470 round 3)", () => {
    expect(isProductionDatabaseHost(TRAILING_DOT_SAFE)).toBe(false);
  });

  it("allows IPv6 loopback with or without brackets (#1470 round 3)", () => {
    expect(isProductionDatabaseHost(IPV6_LOOPBACK_QUERY)).toBe(false);
    expect(isProductionDatabaseHost(IPV6_LOOPBACK_AUTHORITY)).toBe(false);
    expect(isProductionDatabaseHost(LOCAL)).toBe(false);
  });

  it("still refuses genuinely different authority and driver hosts (#1470 round 3)", () => {
    expect(isProductionDatabaseHost(DISAGREE_UNKNOWN)).toBe(true);
    expect(isProductionDatabaseHost(PERCENT_ENCODED_DISAGREE)).toBe(true);
  });

  it("refuses options=project= production selector (#1470 round 3)", () => {
    expect(isProductionDatabaseHost(OPTIONS_PROJECT_BYPASS)).toBe(true);
    const targets = extractDatabaseConnectionTargets(OPTIONS_PROJECT_BYPASS);
    expect(targets?.neonEndpoints).toEqual(["ep-divine-mud-aub01pjx"]);
  });

  it("relaxed mode refuses an unknown hostaddr (#1470 round 3)", () => {
    expect(isProductionDatabaseHost(HOSTADDR_OVERRIDE_SAFE_AUTHORITY)).toBe(
      true,
    );
    expect(
      isProductionDatabaseHost(HOSTADDR_OVERRIDE_SAFE_AUTHORITY, {
        requireProvenSafe: false,
      }),
    ).toBe(true);
    expect(
      validateNonProductionDatabaseIsolation(HOSTADDR_OVERRIDE_SAFE_AUTHORITY, {
        vercelEnv: "preview",
      }),
    ).toMatch(/Production Neon host/);
  });

  it("relaxed mode still allows an ephemeral preview endpoint with no hostaddr (#1470 round 3)", () => {
    expect(
      isProductionDatabaseHost(PREVIEW_BRANCH, { requireProvenSafe: false }),
    ).toBe(false);
    expect(
      validateNonProductionDatabaseIsolation(PREVIEW_BRANCH, {
        vercelEnv: "preview",
      }),
    ).toBeNull();
  });
});

const BARE_SAFE_ID = "ep-little-sound-avxpucoh";
const FULLWIDTH_BARE_SAFE_ID = "ｅｐ－ｌｉｔｔｌｅ－ｓｏｕｎｄ－ａｖｘｐｕｃｏｈ";
const BARE_SAFE_AUTHORITY = `postgresql://u:p@${BARE_SAFE_ID}/app`;
const UNKNOWN_BARE_AUTHORITY =
  "postgresql://u:p@ep-totally-unknown-xx0000/app";
const SELECTOR_SAFE_ON_NONPROD_FQDN = `postgresql://u:p@${BARE_SAFE_ID}-pooler.us-east-1.aws.neon.tech/db?options=endpoint%3D${BARE_SAFE_ID}`;
const SELECTOR_SAFE_ON_LOCALHOST = `postgresql://u:p@localhost/db?options=endpoint%3D${BARE_SAFE_ID}`;
const SELECTOR_SAFE_ON_PROJECT = `postgresql://u:p@${BARE_SAFE_ID}-pooler.us-east-1.aws.neon.tech/db?options=project%3D${BARE_SAFE_ID}`;
const SELECTOR_HOMOGLYPH_ON_NONPROD_FQDN = `postgresql://u:p@${BARE_SAFE_ID}-pooler.us-east-1.aws.neon.tech/db?options=endpoint%3D${FULLWIDTH_BARE_SAFE_ID}`;
const ASCII_PROD_HOST =
  "ep-noisy-wildflower-amb4t05z.us-east-1.aws.neon.tech";
const FULLWIDTH_PROD_HOST =
  "ｅｐ－ｎｏｉｓｙ－ｗｉｌｄｆｌｏｗｅｒ－ａｍｂ４ｔ０５ｚ.us-east-1.aws.neon.tech";
const ASCII_PROD_URL = `postgresql://u:p@${ASCII_PROD_HOST}/db`;
const FULLWIDTH_PROD_URL = `postgresql://u:p@${FULLWIDTH_PROD_HOST}/db`;
const FULLWIDTH_NONPROD_URL =
  "postgresql://u:p@ｅｐ－ｌｉｔｔｌｅ－ｓｏｕｎｄ－ａｖｘｐｕｃｏｈ-pooler.us-east-1.aws.neon.tech/db?sslmode=require";
const FULLWIDTH_DOT_SAFE_HOST =
  "ep-little-sound-avxpucoh-pooler．us-east-1．aws．neon．tech";
const FULLWIDTH_DOT_SAFE_URL = `postgresql://u:p@${FULLWIDTH_DOT_SAFE_HOST}/db`;

describe("database-env-guard selector provenance and IDNA (#1483)", () => {
  it("refuses a bare single-label DNS authority equal to a safe fingerprint", () => {
    expect(isProductionDatabaseHost(BARE_SAFE_AUTHORITY)).toBe(true);
    expect(isProductionDatabaseHost(UNKNOWN_BARE_AUTHORITY)).toBe(true);
  });

  it("still recognises a Neon selector value as proven-safe", () => {
    expect(isProductionDatabaseHost(SELECTOR_SAFE_ON_NONPROD_FQDN)).toBe(
      false,
    );
    expect(isProductionDatabaseHost(SELECTOR_SAFE_ON_LOCALHOST)).toBe(false);
    expect(isProductionDatabaseHost(SELECTOR_SAFE_ON_PROJECT)).toBe(false);
    const targets = extractDatabaseConnectionTargets(
      SELECTOR_SAFE_ON_NONPROD_FQDN,
    );
    expect(targets?.neonEndpoints).toEqual([BARE_SAFE_ID]);
    const homoglyphTargets = extractDatabaseConnectionTargets(
      SELECTOR_HOMOGLYPH_ON_NONPROD_FQDN,
    );
    expect(homoglyphTargets?.neonEndpoints).toEqual([FULLWIDTH_BARE_SAFE_ID]);
    expect(isProductionDatabaseHost(SELECTOR_HOMOGLYPH_ON_NONPROD_FQDN)).toBe(
      true,
    );
  });

  it("treats a full-width production homoglyph as production in both modes", () => {
    expect(FULLWIDTH_PROD_HOST).not.toBe(ASCII_PROD_HOST);
    expect(isProductionDatabaseHost(ASCII_PROD_URL)).toBe(true);
    expect(
      isProductionDatabaseHost(ASCII_PROD_URL, { requireProvenSafe: false }),
    ).toBe(true);
    expect(isProductionDatabaseHost(FULLWIDTH_PROD_URL)).toBe(true);
    expect(
      isProductionDatabaseHost(FULLWIDTH_PROD_URL, {
        requireProvenSafe: false,
      }),
    ).toBe(true);
    expect(
      validateNonProductionDatabaseIsolation(FULLWIDTH_PROD_URL, {
        vercelEnv: "preview",
      }),
    ).toMatch(/Production Neon host/);
  });

  it("still allows documented neon.tech nonprod FQDNs, loopback, and IDNA nonprod", () => {
    expect(isProductionDatabaseHost(LOCAL)).toBe(false);
    expect(isProductionDatabaseHost(LOOPBACK)).toBe(false);
    expect(isProductionDatabaseHost(NONPROD)).toBe(false);
    expect(isProductionDatabaseHost(FULLWIDTH_NONPROD_URL)).toBe(true);
    expect(
      isProductionDatabaseHost(FULLWIDTH_NONPROD_URL, {
        requireProvenSafe: false,
      }),
    ).toBe(false);
    expect(
      validateNonProductionDatabaseIsolation(NONPROD, {
        vercelEnv: "preview",
      }),
    ).toBeNull();
  });

  it("refuses a full-width-dot form of a documented-safe FQDN in strict mode (#1483)", () => {
    expect(FULLWIDTH_DOT_SAFE_HOST.includes(".")).toBe(false);
    expect(isProductionDatabaseHost(FULLWIDTH_DOT_SAFE_URL)).toBe(true);
    expect(
      isProductionDatabaseHost(FULLWIDTH_DOT_SAFE_URL, {
        requireProvenSafe: false,
      }),
    ).toBe(false);
  });
});
