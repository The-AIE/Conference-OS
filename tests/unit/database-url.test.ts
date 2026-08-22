/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for DATABASE_URL safety helpers (TLS #503, isolation #229).
 * Pure validation — no database required.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  assertDatabaseUrlSafety,
  assertDatabaseUrlTls,
  assertNonProductionDatabaseIsolation,
  databaseAuthFailureHint,
  extractDatabaseConnectionTargets,
  extractDatabaseHostname,
  getCanonicalDatabaseUrl,
  hasDatabaseTlsEnforcement,
  isLocalDatabaseHost,
  isProductionDatabaseHost,
  listPresentLegacyDatabaseUrlKeys,
  PRODUCTION_DATABASE_HOST_MARKER,
  validateCanonicalDatabaseUrlSource,
  validateDatabaseUrlTls,
  validateNonProductionDatabaseIsolation,
} from "@/lib/database-url";

const NEON_WITH_TLS =
  "postgresql://user:pass@ep-dev-branch-xxxxx.us-east-1.aws.neon.tech/neondb?sslmode=require";
const NEON_WITHOUT_TLS =
  "postgresql://user:pass@ep-dev-branch-xxxxx.us-east-1.aws.neon.tech/neondb";
const LOCAL_NO_TLS = "postgresql://user:pass@localhost:5432/conference_os";
const LOCAL_IP_NO_TLS = "postgresql://user:pass@127.0.0.1:5432/conference_os";
const PROD_POOLED = `postgresql://user:pass@${PRODUCTION_DATABASE_HOST_MARKER}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const NONPROD_POOLED =
  "postgresql://user:pass@ep-little-sound-avxpucoh-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require";

const originalAllowInsecure = process.env.ALLOW_INSECURE_DATABASE_URL;
const originalAllowProduction = process.env.ALLOW_PRODUCTION_DATABASE_URL;
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalVercelEnv = process.env.VERCEL_ENV;

afterEach(() => {
  if (originalAllowInsecure === undefined) {
    delete process.env.ALLOW_INSECURE_DATABASE_URL;
  } else {
    process.env.ALLOW_INSECURE_DATABASE_URL = originalAllowInsecure;
  }
  if (originalAllowProduction === undefined) {
    delete process.env.ALLOW_PRODUCTION_DATABASE_URL;
  } else {
    process.env.ALLOW_PRODUCTION_DATABASE_URL = originalAllowProduction;
  }
  if (originalDatabaseUrl === undefined) {
    delete process.env.DATABASE_URL;
  } else {
    process.env.DATABASE_URL = originalDatabaseUrl;
  }
  if (originalVercelEnv === undefined) {
    delete process.env.VERCEL_ENV;
  } else {
    process.env.VERCEL_ENV = originalVercelEnv;
  }
});

describe("isLocalDatabaseHost", () => {
  it.each([
    ["localhost", true],
    ["LOCALHOST", true],
    ["127.0.0.1", true],
    ["::1", true],
    ["[::1]", true],
    ["0.0.0.0", true],
    ["db.localhost", true],
    ["ep-dev.us-east-1.aws.neon.tech", false],
    ["db.example.com", false],
    ["", false],
  ])("%s → %s", (host, expected) => {
    expect(isLocalDatabaseHost(host)).toBe(expected);
  });
});

describe("hasDatabaseTlsEnforcement", () => {
  it.each([
    ["sslmode=require", NEON_WITH_TLS, true],
    [
      "sslmode=verify-full",
      "postgresql://u:p@db.example.com/db?sslmode=verify-full",
      true,
    ],
    [
      "sslmode=verify-ca",
      "postgresql://u:p@db.example.com/db?sslmode=verify-ca",
      true,
    ],
    ["ssl=true", "postgresql://u:p@db.example.com/db?ssl=true", true],
    ["ssl=require", "postgresql://u:p@db.example.com/db?ssl=require", true],
    ["missing sslmode", NEON_WITHOUT_TLS, false],
    [
      "sslmode=prefer (not required)",
      "postgresql://u:p@db.example.com/db?sslmode=prefer",
      false,
    ],
    [
      "sslmode=disable",
      "postgresql://u:p@db.example.com/db?sslmode=disable",
      false,
    ],
    ["malformed URL", "not-a-url", false],
  ])("%s", (_label, url, expected) => {
    expect(hasDatabaseTlsEnforcement(url)).toBe(expected);
  });
});

describe("validateDatabaseUrlTls", () => {
  it("accepts remote Neon URLs with sslmode=require", () => {
    expect(validateDatabaseUrlTls(NEON_WITH_TLS)).toBeNull();
  });

  it("rejects remote URLs without TLS enforcement", () => {
    const err = validateDatabaseUrlTls(NEON_WITHOUT_TLS);
    expect(err).toMatch(/sslmode=require/);
    expect(err).toMatch(/non-localhost/);
  });

  it("allows localhost without sslmode", () => {
    expect(validateDatabaseUrlTls(LOCAL_NO_TLS)).toBeNull();
    expect(validateDatabaseUrlTls(LOCAL_IP_NO_TLS)).toBeNull();
  });

  it("allows remote without TLS when allowInsecure is true", () => {
    expect(
      validateDatabaseUrlTls(NEON_WITHOUT_TLS, { allowInsecure: true }),
    ).toBeNull();
  });

  it("tolerates malformed URLs (other validators own that failure)", () => {
    expect(validateDatabaseUrlTls("not-a-url")).toBeNull();
  });

  it("accepts postgres:// scheme with sslmode=require", () => {
    expect(
      validateDatabaseUrlTls(
        "postgres://u:p@ep-x.neon.tech/neondb?sslmode=require",
      ),
    ).toBeNull();
  });
});

describe("assertDatabaseUrlTls", () => {
  it("no-ops when DATABASE_URL is unset", () => {
    expect(() => assertDatabaseUrlTls(undefined)).not.toThrow();
    expect(() => assertDatabaseUrlTls("")).not.toThrow();
  });

  it("throws for remote URLs without TLS", () => {
    expect(() => assertDatabaseUrlTls(NEON_WITHOUT_TLS)).toThrow(
      /DATABASE_URL.*sslmode=require/,
    );
  });

  it("does not throw for remote URLs with sslmode=require", () => {
    expect(() => assertDatabaseUrlTls(NEON_WITH_TLS)).not.toThrow();
  });

  it("does not throw for localhost without TLS", () => {
    expect(() => assertDatabaseUrlTls(LOCAL_NO_TLS)).not.toThrow();
  });

  it("respects ALLOW_INSECURE_DATABASE_URL=1", () => {
    expect(() =>
      assertDatabaseUrlTls(NEON_WITHOUT_TLS, true),
    ).not.toThrow();
  });
});

describe("PRODUCTION_DATABASE_HOST_MARKER / isProductionDatabaseHost", () => {
  it("uses the documented Production host fragment", () => {
    expect(PRODUCTION_DATABASE_HOST_MARKER).toBe(
      "ep-noisy-wildflower-amb4t05z",
    );
  });

  it("detects Production pooled and direct hosts", () => {
    expect(isProductionDatabaseHost(PROD_POOLED)).toBe(true);
    expect(
      isProductionDatabaseHost(
        `postgresql://u:p@${PRODUCTION_DATABASE_HOST_MARKER}.us-east-1.aws.neon.tech/db?sslmode=require`,
      ),
    ).toBe(true);
  });

  it("does not flag nonprod or localhost", () => {
    expect(isProductionDatabaseHost(NONPROD_POOLED)).toBe(false);
    expect(isProductionDatabaseHost(LOCAL_NO_TLS)).toBe(false);
    expect(isProductionDatabaseHost(undefined)).toBe(false);
  });

  it("extractDatabaseHostname returns host only", () => {
    expect(extractDatabaseHostname(PROD_POOLED)).toBe(
      `${PRODUCTION_DATABASE_HOST_MARKER}-pooler.us-east-1.aws.neon.tech`,
    );
    expect(extractDatabaseHostname("not-a-url")).toBeNull();
  });
});

const ISSUE_BYPASS =
  "postgresql://u:p@safe.example/db?host=ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech";
const HOSTADDR_BYPASS = "postgresql://u:p@safe.example/db?hostaddr=203.0.113.10";
const OPTIONS_ENDPOINT_BYPASS =
  "postgresql://u:p@safe.example/db?options=endpoint%3Dep-noisy-wildflower-amb4t05z";
const DISAGREE_UNKNOWN = "postgresql://u:p@safe.example/db?host=other.example";
const PREVIEW_BRANCH =
  "postgresql://u:p@ep-pr-fix-1470-ephemeral.us-east-1.aws.neon.tech/neondb?sslmode=require";
const DEMO_PROD =
  "postgresql://u:p@ep-divine-mud-aub01pjx-pooler.us-east-1.aws.neon.tech/db?sslmode=require";

describe("database-url driver host resolution (#1470)", () => {
  it("extractDatabaseHostname follows pg-connection-string host= precedence", () => {
    expect(extractDatabaseHostname(ISSUE_BYPASS)).toBe(
      "ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech",
    );
  });

  it("collects hostaddr and options=endpoint= as connection targets", () => {
    const hostaddr = extractDatabaseConnectionTargets(HOSTADDR_BYPASS);
    expect(hostaddr?.authorityHost).toBe("safe.example");
    expect(hostaddr?.hostaddr).toBe("203.0.113.10");

    const options = extractDatabaseConnectionTargets(OPTIONS_ENDPOINT_BYPASS);
    expect(options?.neonEndpoints).toEqual(["ep-noisy-wildflower-amb4t05z"]);
  });

  it("refuses the issue ?host= production bypass", () => {
    expect(isProductionDatabaseHost(ISSUE_BYPASS)).toBe(true);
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

  it("refuses demo production even though pinBranch is null", () => {
    expect(isProductionDatabaseHost(DEMO_PROD)).toBe(true);
  });

  it("isProductionDatabaseHost is true in strict mode for a preview/<branch>-style endpoint that is not ep-little-sound-avxpucoh", () => {
    expect(PREVIEW_BRANCH.includes("ep-little-sound-avxpucoh")).toBe(false);
    expect(isProductionDatabaseHost(PREVIEW_BRANCH)).toBe(true);
  });

  it("isProductionDatabaseHost is false in build-isolation mode for that same preview-branch endpoint", () => {
    expect(
      isProductionDatabaseHost(PREVIEW_BRANCH, { requireProvenSafe: false }),
    ).toBe(false);
  });

  it("preview isolation allows a legitimate Neon preview-branch endpoint", () => {
    expect(
      validateNonProductionDatabaseIsolation(PREVIEW_BRANCH, {
        vercelEnv: "preview",
      }),
    ).toBeNull();
  });

  it("preview isolation still refuses the ?host= bypass", () => {
    expect(
      validateNonProductionDatabaseIsolation(ISSUE_BYPASS, {
        vercelEnv: "preview",
      }),
    ).toMatch(/Production Neon host/);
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

describe("database-url fail-closed (#1470 round 3)", () => {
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
    expect(isProductionDatabaseHost(LOCAL_NO_TLS)).toBe(false);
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

describe("database-url selector provenance and IDNA (#1483)", () => {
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
    // Provenance is not enough when the selector itself is an IDNA
    // homoglyph of a safe id — the old unconditional equality accepted
    // the ASCII selector and IDNA-on-allowlist accepted the homoglyph.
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
    expect(isProductionDatabaseHost(LOCAL_NO_TLS)).toBe(false);
    expect(isProductionDatabaseHost(NONPROD_POOLED)).toBe(false);
    expect(isProductionDatabaseHost(FULLWIDTH_NONPROD_URL)).toBe(true);
    expect(
      isProductionDatabaseHost(FULLWIDTH_NONPROD_URL, {
        requireProvenSafe: false,
      }),
    ).toBe(false);
    expect(
      validateNonProductionDatabaseIsolation(NONPROD_POOLED, {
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

describe("getCanonicalDatabaseUrl / legacy source", () => {
  it("reads only DATABASE_URL", () => {
    expect(
      getCanonicalDatabaseUrl({
        DATABASE_URL: NEON_WITH_TLS,
        POSTGRES_URL: "postgresql://ignored",
      }),
    ).toBe(NEON_WITH_TLS);
  });

  it("treats blank DATABASE_URL as unset", () => {
    expect(getCanonicalDatabaseUrl({ DATABASE_URL: "   " })).toBeUndefined();
  });

  it("lists present legacy keys", () => {
    expect(
      listPresentLegacyDatabaseUrlKeys({
        POSTGRES_URL: "postgresql://x",
        conferenceos_DATABASE_URL: "postgresql://y",
        DATABASE_URL: NEON_WITH_TLS,
      }),
    ).toEqual(
      expect.arrayContaining([
        "conferenceos_DATABASE_URL",
        "POSTGRES_URL",
      ]),
    );
  });

  it("fails loudly when only legacy aliases are set", () => {
    const err = validateCanonicalDatabaseUrlSource({
      POSTGRES_URL: "postgresql://sidecar-only",
      conferenceos_DATABASE_URL: "postgresql://legacy",
    });
    expect(err).toMatch(/unprefixed DATABASE_URL/);
    expect(err).toMatch(/POSTGRES_URL/);
    expect(err).toMatch(/conferenceos_DATABASE_URL/);
  });

  it("accepts missing DATABASE_URL when no legacy aliases exist", () => {
    expect(validateCanonicalDatabaseUrlSource({})).toBeNull();
  });

  it("accepts DATABASE_URL even if sidecars exist", () => {
    expect(
      validateCanonicalDatabaseUrlSource({
        DATABASE_URL: NEON_WITH_TLS,
        POSTGRES_URL: "postgresql://ignored",
      }),
    ).toBeNull();
  });
});

describe("validateNonProductionDatabaseIsolation (#229)", () => {
  it("allows Production host when VERCEL_ENV=production", () => {
    expect(
      validateNonProductionDatabaseIsolation(PROD_POOLED, {
        vercelEnv: "production",
      }),
    ).toBeNull();
  });

  it("rejects Production host in preview", () => {
    const err = validateNonProductionDatabaseIsolation(PROD_POOLED, {
      vercelEnv: "preview",
    });
    expect(err).toMatch(/Production Neon host/);
    expect(err).toMatch(/preview/);
    expect(err).toMatch(/conference-os-nonprod/);
  });

  it("rejects Production host in development", () => {
    const err = validateNonProductionDatabaseIsolation(PROD_POOLED, {
      vercelEnv: "development",
    });
    expect(err).toMatch(/development/);
  });

  it("rejects Production host when VERCEL_ENV is unset (local)", () => {
    const err = validateNonProductionDatabaseIsolation(PROD_POOLED, {
      vercelEnv: undefined,
    });
    expect(err).toMatch(/non-production/);
  });

  it("allows nonprod host in preview", () => {
    expect(
      validateNonProductionDatabaseIsolation(NONPROD_POOLED, {
        vercelEnv: "preview",
      }),
    ).toBeNull();
  });

  it("respects ALLOW_PRODUCTION_DATABASE_URL escape hatch", () => {
    expect(
      validateNonProductionDatabaseIsolation(PROD_POOLED, {
        vercelEnv: "preview",
        allowProductionDatabaseUrl: true,
      }),
    ).toBeNull();
  });

  it("assertNonProductionDatabaseIsolation throws on preview+prod host", () => {
    expect(() =>
      assertNonProductionDatabaseIsolation(PROD_POOLED, {
        vercelEnv: "preview",
        allowProductionDatabaseUrl: false,
      }),
    ).toThrow(/DATABASE_URL.*Production Neon host/);
  });
});

describe("assertDatabaseUrlSafety", () => {
  it("throws when only legacy aliases are present", () => {
    expect(() =>
      assertDatabaseUrlSafety({
        POSTGRES_URL: "postgresql://x?sslmode=require",
        VERCEL_ENV: "preview",
      }),
    ).toThrow(/unprefixed DATABASE_URL/);
  });

  it("throws when preview uses Production host", () => {
    expect(() =>
      assertDatabaseUrlSafety({
        DATABASE_URL: PROD_POOLED,
        VERCEL_ENV: "preview",
      }),
    ).toThrow(/Production Neon host/);
  });

  it("passes for preview + nonprod + TLS", () => {
    expect(() =>
      assertDatabaseUrlSafety({
        DATABASE_URL: NONPROD_POOLED,
        VERCEL_ENV: "preview",
      }),
    ).not.toThrow();
  });

  it("passes for production + Production host + TLS", () => {
    expect(() =>
      assertDatabaseUrlSafety({
        DATABASE_URL: PROD_POOLED,
        VERCEL_ENV: "production",
      }),
    ).not.toThrow();
  });
});

describe("databaseAuthFailureHint", () => {
  it("returns rotation guidance for auth failures", () => {
    const hint = databaseAuthFailureHint(
      "Error: P1000 Authentication failed against database server",
    );
    expect(hint).toMatch(/rotated/);
    expect(hint).toMatch(/issue-229/);
  });

  it("returns null for unrelated errors", () => {
    expect(databaseAuthFailureHint("connection timed out")).toBeNull();
  });
});
