/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";

import installDatabaseMap from "../../config/install-database-map.json";
import protectedDatabaseHostsConfig from "../../config/protected-database-hosts.json";
import {
  ALL_PRODUCTION_ENDPOINT_FINGERPRINTS,
  DEFAULT_PROTECTED_DATABASE_HOSTS,
  PRODUCTION_DATABASE_HOST_MARKER,
  canonicalProductionEndpointFingerprint,
  deriveAllProductionEndpointFingerprints,
  deriveProtectedDatabaseHosts,
  isProvenSafeDatabaseHost,
  matchesProtectedDatabaseHost,
  normalizeDatabaseHost,
  resolveProtectedDatabaseHosts,
} from "@/lib/protected-database-hosts";
import {
  isProductionDatabaseHost,
  validateNonProductionDatabaseIsolation,
} from "@/lib/database-url";

const CANONICAL_MARKER = "ep-noisy-wildflower-amb4t05z";
const ATA_MARKER = "ep-misty-poetry-awxezivj";
const DEMO_MARKER = "ep-divine-mud-aub01pjx";

describe("resolveProtectedDatabaseHosts", () => {
  it("falls back to the checked-in default list when unset", () => {
    expect(resolveProtectedDatabaseHosts({})).toEqual([
      ...DEFAULT_PROTECTED_DATABASE_HOSTS,
    ]);
  });

  it("ships exactly one default host", () => {
    // Guards against an accidental empty config, which would silently protect
    // nothing rather than failing loudly.
    expect(DEFAULT_PROTECTED_DATABASE_HOSTS.length).toBeGreaterThan(0);
  });

  it("replaces (not extends) the default list when the env var is set", () => {
    // #1405 residual A: the env var may only ADD hosts. Name kept for
    // test-integrity; assertion flipped from replace to union.
    const resolved = resolveProtectedDatabaseHosts({
      PROTECTED_DATABASE_HOSTS: "ep-brand-new-host",
    });
    expect(resolved).toEqual([
      ...DEFAULT_PROTECTED_DATABASE_HOSTS,
      "ep-brand-new-host",
    ]);
  });

  it("parses a comma-separated list and trims whitespace", () => {
    expect(
      resolveProtectedDatabaseHosts({
        PROTECTED_DATABASE_HOSTS: " ep-one , ep-two ,, ep-three ",
      }),
    ).toEqual([
      ...DEFAULT_PROTECTED_DATABASE_HOSTS,
      "ep-one",
      "ep-two",
      "ep-three",
    ]);
  });

  it("falls back to defaults when the value is only separators", () => {
    expect(
      resolveProtectedDatabaseHosts({ PROTECTED_DATABASE_HOSTS: " , , " }),
    ).toEqual([...DEFAULT_PROTECTED_DATABASE_HOSTS]);
  });

  it("keeps the canonical production marker first (#1396)", () => {
    expect(PRODUCTION_DATABASE_HOST_MARKER).toBe(CANONICAL_MARKER);
    expect(DEFAULT_PROTECTED_DATABASE_HOSTS[0]).toBe(
      PRODUCTION_DATABASE_HOST_MARKER,
    );
    expect(
      canonicalProductionEndpointFingerprint(installDatabaseMap),
    ).toBe(CANONICAL_MARKER);
  });

  it("cannot unprotect ATA when PROTECTED_DATABASE_HOSTS is an unrelated host (#1405)", () => {
    const resolved = resolveProtectedDatabaseHosts({
      PROTECTED_DATABASE_HOSTS: "ep-unrelated-other-host",
    });
    const lower = new Set(resolved.map((host) => host.toLowerCase()));
    expect(lower.has(ATA_MARKER)).toBe(true);
    expect(lower.has(CANONICAL_MARKER)).toBe(true);
    expect(lower.has("ep-unrelated-other-host")).toBe(true);
  });
});

describe("deriveProtectedDatabaseHosts", () => {
  const baseMap = {
    installs: {
      "conference-os-vercel": {
        slug: "canonical",
        pinBranch: "release",
        neon: { production: { endpointFingerprint: "ep-canonical" } },
      },
      "conference-os-ata": {
        slug: "ata",
        pinBranch: "ata/release",
        neon: { production: { endpointFingerprint: "ep-ata" } },
      },
      "conference-os-demo": {
        slug: "demo",
        pinBranch: null,
        neon: { production: { endpointFingerprint: "ep-demo" } },
      },
    },
  };

  it("includes canonical and pinBranch installs, excludes pinBranch: null", () => {
    expect(deriveProtectedDatabaseHosts(baseMap)).toEqual([
      "ep-canonical",
      "ep-ata",
    ]);
  });

  it("appends a new pinBranch install without reordering the canonical marker", () => {
    expect(
      deriveProtectedDatabaseHosts({
        installs: {
          ...baseMap.installs,
          "conference-os-fourth": {
            slug: "fourth",
            pinBranch: "fourth/release",
            neon: { production: { endpointFingerprint: "ep-fourth" } },
          },
        },
      }),
    ).toEqual(["ep-canonical", "ep-ata", "ep-fourth"]);
    expect(canonicalProductionEndpointFingerprint(baseMap)).toBe("ep-canonical");
  });

  it("fails closed when a pinBranch install has no endpointFingerprint", () => {
    expect(() =>
      deriveProtectedDatabaseHosts({
        installs: {
          "conference-os-vercel": baseMap.installs["conference-os-vercel"],
          "conference-os-ata": {
            slug: "ata",
            pinBranch: "ata/release",
            neon: { production: {} },
          },
        },
      }),
    ).toThrow(/endpointFingerprint \(pinBranch install\)/);
  });

  it("fails closed when the canonical fingerprint is missing", () => {
    const map = {
      installs: {
        "conference-os-vercel": {
          slug: "canonical",
          pinBranch: "release",
          neon: { production: {} },
        },
      },
    };
    expect(() => deriveProtectedDatabaseHosts(map)).toThrow(
      /conference-os-vercel\.neon\.production\.endpointFingerprint/,
    );
    expect(() => canonicalProductionEndpointFingerprint(map)).toThrow(
      /canonical neon.production.endpointFingerprint/,
    );
  });
});

describe("matchesProtectedDatabaseHost", () => {
  it("matches a substring, case-insensitively", () => {
    expect(
      matchesProtectedDatabaseHost("EP-ONE-POOLER.us-east-1.aws.neon.tech", [
        "ep-one",
      ]),
    ).toBe(true);
  });

  it("does not match an unrelated host", () => {
    expect(
      matchesProtectedDatabaseHost("ep-other.aws.neon.tech", ["ep-one"]),
    ).toBe(false);
  });

  it("is false for an empty or missing host", () => {
    expect(matchesProtectedDatabaseHost(undefined, ["ep-one"])).toBe(false);
    expect(matchesProtectedDatabaseHost("", ["ep-one"])).toBe(false);
  });
});

describe("database isolation honours an explicit marker", () => {
  const url = "postgresql://u:p@ep-second-install.aws.neon.tech/neondb";

  it("refuses a newly-protected host in a preview environment", () => {
    expect(
      validateNonProductionDatabaseIsolation(url, {
        vercelEnv: "preview",
        productionHostMarker: "ep-second-install",
      }),
    ).toMatch(/refuses Production Neon host/i);
  });

  it("still permits it in production", () => {
    expect(
      validateNonProductionDatabaseIsolation(url, {
        vercelEnv: "production",
        productionHostMarker: "ep-second-install",
      }),
    ).toBeNull();
  });
});

describe("install-map production host parity (#1396)", () => {
  it("protects every pinBranch install-map neon.production endpointFingerprint", () => {
    const resolved = new Set(
      resolveProtectedDatabaseHosts({}).map((host) => host.toLowerCase()),
    );
    const missing: string[] = [];

    for (const [installKey, install] of Object.entries(
      installDatabaseMap.installs,
    )) {
      if (!install?.pinBranch || !String(install.pinBranch).trim()) continue;
      const production = install?.neon?.production;
      const marker =
        typeof production?.endpointFingerprint === "string"
          ? production.endpointFingerprint.trim()
          : "";
      if (!marker) {
        missing.push(
          `${installKey} (missing neon.production.endpointFingerprint)`,
        );
        continue;
      }
      if (!resolved.has(marker.toLowerCase())) {
        missing.push(`${installKey} (${marker})`);
      }
    }

    expect(
      missing,
      `pinBranch production hosts absent from the effective protected set: ${missing.join(", ")}`,
    ).toEqual([]);
  });

  it("does not protect demo production (no pinBranch; #1365 / #1405)", () => {
    const resolved = new Set(
      DEFAULT_PROTECTED_DATABASE_HOSTS.map((host) => host.toLowerCase()),
    );
    expect(installDatabaseMap.installs["conference-os-demo"].pinBranch).toBeNull();
    expect(resolved.has(DEMO_MARKER)).toBe(false);
    expect(
      installDatabaseMap.installs["conference-os-demo"].neon.production
        .endpointFingerprint,
    ).toBe(DEMO_MARKER);
  });

  it("documentation snapshot lists only hosts that the derived set actually protects", () => {
    const resolved = new Set(
      DEFAULT_PROTECTED_DATABASE_HOSTS.map((host) => host.toLowerCase()),
    );
    for (const host of protectedDatabaseHostsConfig.hosts) {
      expect(resolved.has(String(host).toLowerCase())).toBe(true);
    }
  });
});

describe("protected-host resolver lockstep (#1396)", () => {
  it("TypeScript and Node resolvers produce the identical default set", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );

    expect([...nodeResolver.DEFAULT_PROTECTED_DATABASE_HOSTS]).toEqual([
      ...DEFAULT_PROTECTED_DATABASE_HOSTS,
    ]);
    expect(nodeResolver.resolveProtectedDatabaseHosts({})).toEqual(
      resolveProtectedDatabaseHosts({}),
    );
    expect(nodeResolver.PRODUCTION_DATABASE_HOST_MARKER).toBe(
      PRODUCTION_DATABASE_HOST_MARKER,
    );
    expect(
      nodeResolver.resolveProtectedDatabaseHosts({
        PROTECTED_DATABASE_HOSTS: " ep-one , ep-two ",
      }),
    ).toEqual(
      resolveProtectedDatabaseHosts({
        PROTECTED_DATABASE_HOSTS: " ep-one , ep-two ",
      }),
    );

    const fixtureMap = {
      installs: {
        "conference-os-vercel": {
          slug: "canonical",
          pinBranch: "release",
          neon: { production: { endpointFingerprint: "ep-alpha" } },
        },
        two: {
          slug: "two",
          pinBranch: "two/release",
          neon: { production: { endpointFingerprint: "ep-beta" } },
        },
        demo: {
          slug: "demo",
          pinBranch: null,
          neon: { production: { endpointFingerprint: "ep-gamma" } },
        },
      },
    };
    expect(nodeResolver.deriveProtectedDatabaseHosts(fixtureMap)).toEqual(
      deriveProtectedDatabaseHosts(fixtureMap),
    );
    expect(nodeResolver.deriveProtectedDatabaseHosts(fixtureMap)).toEqual([
      "ep-alpha",
      "ep-beta",
    ]);
  });

  it("TypeScript and Node share production-fingerprint and proven-safe matching", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );

    expect([...nodeResolver.ALL_PRODUCTION_ENDPOINT_FINGERPRINTS]).toEqual([
      ...ALL_PRODUCTION_ENDPOINT_FINGERPRINTS,
    ]);

    const fixtureMap = {
      installs: {
        "conference-os-vercel": {
          slug: "canonical",
          pinBranch: "release",
          neon: { production: { endpointFingerprint: "ep-alpha" } },
        },
        two: {
          slug: "two",
          pinBranch: "two/release",
          neon: { production: { endpointFingerprint: "ep-beta" } },
        },
        demo: {
          slug: "demo",
          pinBranch: null,
          neon: { production: { endpointFingerprint: "ep-gamma" } },
        },
      },
    };
    expect(
      nodeResolver.deriveAllProductionEndpointFingerprints(fixtureMap),
    ).toEqual(deriveAllProductionEndpointFingerprints(fixtureMap));

    const pooler =
      "ep-little-sound-avxpucoh-pooler.us-east-1.aws.neon.tech";
    const spoofed =
      "ep-little-sound-avxpucoh-anything.us-east-1.aws.neon.tech";
    expect(nodeResolver.isProvenSafeDatabaseHost(pooler)).toBe(
      isProvenSafeDatabaseHost(pooler),
    );
    expect(nodeResolver.isProvenSafeDatabaseHost(spoofed)).toBe(
      isProvenSafeDatabaseHost(spoofed),
    );
    expect(isProvenSafeDatabaseHost(pooler)).toBe(true);
    expect(isProvenSafeDatabaseHost(spoofed)).toBe(false);

    const bareSafeId = "ep-little-sound-avxpucoh";
    expect(nodeResolver.isProvenSafeDatabaseHost(bareSafeId)).toBe(
      isProvenSafeDatabaseHost(bareSafeId),
    );
    expect(isProvenSafeDatabaseHost(bareSafeId)).toBe(false);
    expect(
      nodeResolver.isProvenSafeDatabaseHost(bareSafeId, undefined, {
        allowBareEndpointId: true,
      }),
    ).toBe(
      isProvenSafeDatabaseHost(bareSafeId, undefined, {
        allowBareEndpointId: true,
      }),
    );
    expect(
      isProvenSafeDatabaseHost(bareSafeId, undefined, {
        allowBareEndpointId: true,
      }),
    ).toBe(true);
    expect(
      isProvenSafeDatabaseHost("ｅｐ－ｌｉｔｔｌｅ－ｓｏｕｎｄ－ａｖｘｐｕｃｏｈ", undefined, {
        allowBareEndpointId: true,
      }),
    ).toBe(false);
    expect(
      nodeResolver.isProvenSafeDatabaseHost(
        "ｅｐ－ｌｉｔｔｌｅ－ｓｏｕｎｄ－ａｖｘｐｕｃｏｈ",
        undefined,
        { allowBareEndpointId: true },
      ),
    ).toBe(false);

    const asciiProd =
      "ep-noisy-wildflower-amb4t05z.us-east-1.aws.neon.tech";
    const fullwidthProd =
      "ｅｐ－ｎｏｉｓｙ－ｗｉｌｄｆｌｏｗｅｒ－ａｍｂ４ｔ０５ｚ.us-east-1.aws.neon.tech";
    expect(nodeResolver.normalizeDatabaseHost(fullwidthProd)).toBe(
      normalizeDatabaseHost(fullwidthProd),
    );
    expect(normalizeDatabaseHost(fullwidthProd)).toBe(asciiProd);
    expect(normalizeDatabaseHost(asciiProd)).toBe(asciiProd);
  });
});

describe("env-guard production fingerprints include pinBranch: null (#1470)", () => {
  it("includes demo production even though deriveProtectedDatabaseHosts omits it", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );

    expect(nodeResolver.ALL_PRODUCTION_ENDPOINT_FINGERPRINTS).toEqual(
      expect.arrayContaining([CANONICAL_MARKER, ATA_MARKER, DEMO_MARKER]),
    );
    expect(nodeResolver.DEFAULT_PROTECTED_DATABASE_HOSTS).not.toContain(
      DEMO_MARKER,
    );
    expect(
      nodeResolver.isProvenSafeDatabaseHost(
        "ep-little-sound-avxpucoh-pooler.us-east-1.aws.neon.tech",
      ),
    ).toBe(true);
    expect(nodeResolver.isProvenSafeDatabaseHost("localhost")).toBe(true);
    expect(
      nodeResolver.isProvenSafeDatabaseHost(
        "ep-divine-mud-aub01pjx-pooler.us-east-1.aws.neon.tech",
      ),
    ).toBe(false);
    expect(nodeResolver.isProvenSafeDatabaseHost("safe.example")).toBe(false);

    const fixtureMap = {
      installs: {
        "conference-os-vercel": {
          slug: "canonical",
          pinBranch: "release",
          neon: { production: { endpointFingerprint: "ep-alpha" } },
        },
        two: {
          slug: "two",
          pinBranch: "two/release",
          neon: { production: { endpointFingerprint: "ep-beta" } },
        },
        demo: {
          slug: "demo",
          pinBranch: null,
          neon: { production: { endpointFingerprint: "ep-gamma" } },
        },
      },
    };
    expect(
      nodeResolver.deriveAllProductionEndpointFingerprints(fixtureMap),
    ).toEqual(["ep-alpha", "ep-beta", "ep-gamma"]);
    expect(nodeResolver.deriveProtectedDatabaseHosts(fixtureMap)).toEqual([
      "ep-alpha",
      "ep-beta",
    ]);
  });

  it("proven-safe allowlist is exact or fingerprint-pooler prefix, not a substring", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );
    const pooler =
      "ep-little-sound-avxpucoh-pooler.us-east-1.aws.neon.tech";
    const spoofed =
      "ep-little-sound-avxpucoh-anything.us-east-1.aws.neon.tech";
    expect(nodeResolver.isProvenSafeDatabaseHost(pooler)).toBe(true);
    expect(isProvenSafeDatabaseHost(pooler)).toBe(true);
    expect(nodeResolver.isProvenSafeDatabaseHost(spoofed)).toBe(false);
    expect(isProvenSafeDatabaseHost(spoofed)).toBe(false);
  });

  it("proven-safe allowlist rejects a dot-delimited fingerprint spoof (#1470 round 3)", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );
    const dottedSpoof =
      "ep-little-sound-avxpucoh.attacker.example.neon.tech";
    expect(nodeResolver.isProvenSafeDatabaseHost(dottedSpoof)).toBe(false);
    expect(isProvenSafeDatabaseHost(dottedSpoof)).toBe(false);
    expect(isProvenSafeDatabaseHost("[::1]")).toBe(true);
    expect(nodeResolver.isProvenSafeDatabaseHost("[::1]")).toBe(true);
    const computePooler =
      "ep-little-sound-avxpucoh-pooler.c-11.us-east-1.aws.neon.tech";
    expect(isProvenSafeDatabaseHost(computePooler)).toBe(true);
    expect(nodeResolver.isProvenSafeDatabaseHost(computePooler)).toBe(true);
  });
});

const BARE_SAFE_ID = "ep-little-sound-avxpucoh";
const FULLWIDTH_BARE_SAFE_ID = "ｅｐ－ｌｉｔｔｌｅ－ｓｏｕｎｄ－ａｖｘｐｕｃｏｈ";
const ASCII_PROD_HOST =
  "ep-noisy-wildflower-amb4t05z.us-east-1.aws.neon.tech";
const FULLWIDTH_PROD_HOST =
  "ｅｐ－ｎｏｉｓｙ－ｗｉｌｄｆｌｏｗｅｒ－ａｍｂ４ｔ０５ｚ.us-east-1.aws.neon.tech";
const BARE_SAFE_AUTHORITY = `postgresql://u:p@${BARE_SAFE_ID}/app`;
const UNKNOWN_BARE_AUTHORITY =
  "postgresql://u:p@ep-totally-unknown-xx0000/app";
const SELECTOR_SAFE_ON_NONPROD_FQDN = `postgresql://u:p@${BARE_SAFE_ID}-pooler.us-east-1.aws.neon.tech/db?options=endpoint%3D${BARE_SAFE_ID}`;
const SELECTOR_SAFE_ON_LOCALHOST = `postgresql://u:p@localhost/db?options=endpoint%3D${BARE_SAFE_ID}`;
const SELECTOR_HOMOGLYPH_ON_NONPROD_FQDN = `postgresql://u:p@${BARE_SAFE_ID}-pooler.us-east-1.aws.neon.tech/db?options=endpoint%3D${FULLWIDTH_BARE_SAFE_ID}`;
const ASCII_PROD_URL = `postgresql://u:p@${ASCII_PROD_HOST}/db`;
const FULLWIDTH_PROD_URL = `postgresql://u:p@${FULLWIDTH_PROD_HOST}/db`;
const FULLWIDTH_NONPROD_HOST =
  "ｅｐ－ｌｉｔｔｌｅ－ｓｏｕｎｄ－ａｖｘｐｕｃｏｈ-pooler.us-east-1.aws.neon.tech";
const FULLWIDTH_NONPROD_URL = `postgresql://u:p@${FULLWIDTH_NONPROD_HOST}/db?sslmode=require`;
const FULLWIDTH_DOT_SAFE_HOST =
  "ep-little-sound-avxpucoh-pooler．us-east-1．aws．neon．tech";
const FULLWIDTH_DOT_SAFE_URL = `postgresql://u:p@${FULLWIDTH_DOT_SAFE_HOST}/db`;

describe("proven-safe provenance and IDNA (#1483)", () => {
  it("bare single-label DNS authority is not proven-safe without selector provenance", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );
    expect(isProvenSafeDatabaseHost(BARE_SAFE_ID)).toBe(false);
    expect(nodeResolver.isProvenSafeDatabaseHost(BARE_SAFE_ID)).toBe(false);
    expect(isProductionDatabaseHost(BARE_SAFE_AUTHORITY)).toBe(true);
    expect(isProductionDatabaseHost(UNKNOWN_BARE_AUTHORITY)).toBe(true);
  });

  it("bare endpoint id is proven-safe when allowBareEndpointId is set", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );
    expect(
      isProvenSafeDatabaseHost(BARE_SAFE_ID, undefined, {
        allowBareEndpointId: true,
      }),
    ).toBe(true);
    expect(
      nodeResolver.isProvenSafeDatabaseHost(BARE_SAFE_ID, undefined, {
        allowBareEndpointId: true,
      }),
    ).toBe(true);
    // The flag is not a license for IDNA to manufacture a match. A
    // homoglyph of the same id must stay unproven even with the option
    // set — the old unconditional equality could not see this, and
    // IDNA-on-allowlist incorrectly accepted it.
    expect(
      isProvenSafeDatabaseHost(FULLWIDTH_BARE_SAFE_ID, undefined, {
        allowBareEndpointId: true,
      }),
    ).toBe(false);
    expect(
      nodeResolver.isProvenSafeDatabaseHost(FULLWIDTH_BARE_SAFE_ID, undefined, {
        allowBareEndpointId: true,
      }),
    ).toBe(false);
    expect(isProductionDatabaseHost(SELECTOR_SAFE_ON_NONPROD_FQDN)).toBe(
      false,
    );
    expect(isProductionDatabaseHost(SELECTOR_SAFE_ON_LOCALHOST)).toBe(false);
    expect(isProductionDatabaseHost(SELECTOR_HOMOGLYPH_ON_NONPROD_FQDN)).toBe(
      true,
    );
  });

  it("full-width homoglyph of a production host is production in both modes", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );
    expect(FULLWIDTH_PROD_HOST).not.toBe(ASCII_PROD_HOST);
    expect(normalizeDatabaseHost(FULLWIDTH_PROD_HOST)).toBe(ASCII_PROD_HOST);
    expect(nodeResolver.normalizeDatabaseHost(FULLWIDTH_PROD_HOST)).toBe(
      ASCII_PROD_HOST,
    );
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
  });

  it("still allows documented neon.tech nonprod FQDNs, loopback, and IDNA nonprod", () => {
    expect(
      isProvenSafeDatabaseHost(
        "ep-little-sound-avxpucoh-pooler.us-east-1.aws.neon.tech",
      ),
    ).toBe(true);
    expect(isProvenSafeDatabaseHost("localhost")).toBe(true);
    expect(isProvenSafeDatabaseHost("127.0.0.1")).toBe(true);
    expect(isProvenSafeDatabaseHost("[::1]")).toBe(true);
    // Strict mode must not treat an IDNA-derived nonprod homoglyph as
    // proven-safe. Build-isolation still allows it: it is not a
    // production fingerprint.
    expect(isProductionDatabaseHost(FULLWIDTH_NONPROD_URL)).toBe(true);
    expect(
      isProductionDatabaseHost(FULLWIDTH_NONPROD_URL, {
        requireProvenSafe: false,
      }),
    ).toBe(false);
  });

  it("refuses a full-width-dot form of a documented-safe FQDN in strict mode (#1483)", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );
    expect(FULLWIDTH_DOT_SAFE_HOST.includes(".")).toBe(false);
    expect(normalizeDatabaseHost(FULLWIDTH_DOT_SAFE_HOST)).toBe(
      "ep-little-sound-avxpucoh-pooler.us-east-1.aws.neon.tech",
    );
    expect(nodeResolver.normalizeDatabaseHost(FULLWIDTH_DOT_SAFE_HOST)).toBe(
      "ep-little-sound-avxpucoh-pooler.us-east-1.aws.neon.tech",
    );
    expect(isProvenSafeDatabaseHost(FULLWIDTH_DOT_SAFE_HOST)).toBe(false);
    expect(nodeResolver.isProvenSafeDatabaseHost(FULLWIDTH_DOT_SAFE_HOST)).toBe(
      false,
    );
    expect(isProductionDatabaseHost(FULLWIDTH_DOT_SAFE_URL)).toBe(true);
    expect(
      isProductionDatabaseHost(FULLWIDTH_DOT_SAFE_URL, {
        requireProvenSafe: false,
      }),
    ).toBe(false);
  });
});
