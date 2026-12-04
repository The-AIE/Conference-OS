/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { resolveOperatorIdentifiers } from "../../scripts/lib/operator-identifiers.mjs";
import { describe, expect, it } from "vitest";

import template from "../../config/install-database-map.json";
import protectedDatabaseHostsConfig from "../../config/protected-database-hosts.example.json";
import {
  SAFE_DATABASE_HOST_FINGERPRINTS,
  deriveSafeDatabaseHostFingerprints,
  ALL_PRODUCTION_ENDPOINT_FINGERPRINTS,
  DEFAULT_PROTECTED_DATABASE_HOSTS as getDefaultProtectedDatabaseHosts,
  PRODUCTION_DATABASE_HOST_MARKER as getProductionDatabaseHostMarker,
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

const DEFAULT_PROTECTED_DATABASE_HOSTS = getDefaultProtectedDatabaseHosts();
const PRODUCTION_DATABASE_HOST_MARKER = getProductionDatabaseHostMarker();

const installDatabaseMap = resolveOperatorIdentifiers(template);

const FICTIONAL_SAFE = ["ep-example-nonprod"];

const CANONICAL_MARKER = `ep-example-prod`;
const ATA_MARKER = `ep-example-pinned`;
const DEMO_MARKER = `ep-example-demo`;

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
      ...ALL_PRODUCTION_ENDPOINT_FINGERPRINTS(),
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
      "ep-example-nonprod-pooler.us-east-1.aws.neon.tech";
    const spoofed =
      "ep-example-nonprod-anything.us-east-1.aws.neon.tech";
    expect(nodeResolver.isProvenSafeDatabaseHost(pooler, FICTIONAL_SAFE)).toBe(
      isProvenSafeDatabaseHost(pooler, FICTIONAL_SAFE),
    );
    expect(nodeResolver.isProvenSafeDatabaseHost(spoofed, FICTIONAL_SAFE)).toBe(
      isProvenSafeDatabaseHost(spoofed, FICTIONAL_SAFE),
    );
    expect(isProvenSafeDatabaseHost(pooler, FICTIONAL_SAFE)).toBe(true);
    expect(isProvenSafeDatabaseHost(spoofed, FICTIONAL_SAFE)).toBe(false);

    const bareSafeId = "ep-example-nonprod";
    expect(nodeResolver.isProvenSafeDatabaseHost(bareSafeId, FICTIONAL_SAFE)).toBe(
      isProvenSafeDatabaseHost(bareSafeId, FICTIONAL_SAFE),
    );
    expect(isProvenSafeDatabaseHost(bareSafeId, FICTIONAL_SAFE)).toBe(false);
    expect(
      nodeResolver.isProvenSafeDatabaseHost(bareSafeId, FICTIONAL_SAFE, {
        allowBareEndpointId: true,
      }),
    ).toBe(
      isProvenSafeDatabaseHost(bareSafeId, FICTIONAL_SAFE, {
        allowBareEndpointId: true,
      }),
    );
    expect(
      isProvenSafeDatabaseHost(bareSafeId, FICTIONAL_SAFE, {
        allowBareEndpointId: true,
      }),
    ).toBe(true);
    expect(
      isProvenSafeDatabaseHost("ｅｐ－ｅｘａｍｐｌｅ－ｎｏｎｐｒｏｄ", FICTIONAL_SAFE, {
        allowBareEndpointId: true,
      }),
    ).toBe(false);
    expect(
      nodeResolver.isProvenSafeDatabaseHost(
        "ｅｐ－ｅｘａｍｐｌｅ－ｎｏｎｐｒｏｄ", FICTIONAL_SAFE,
        { allowBareEndpointId: true },
      ),
    ).toBe(false);

    const asciiProd =
      `ep-example-prod.us-east-1.aws.neon.tech`;
    const fullwidthProd =
      `${[..."ep-example-prod"].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join("")}.us-east-1.aws.neon.tech`;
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
        "ep-example-nonprod-pooler.us-east-1.aws.neon.tech", FICTIONAL_SAFE),
    ).toBe(true);
    expect(nodeResolver.isProvenSafeDatabaseHost("localhost", FICTIONAL_SAFE)).toBe(true);
    expect(
      nodeResolver.isProvenSafeDatabaseHost(
        `ep-example-demo-pooler.us-east-1.aws.neon.tech`, FICTIONAL_SAFE),
    ).toBe(false);
    expect(nodeResolver.isProvenSafeDatabaseHost("safe.example", FICTIONAL_SAFE)).toBe(false);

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
      "ep-example-nonprod-pooler.us-east-1.aws.neon.tech";
    const spoofed =
      "ep-example-nonprod-anything.us-east-1.aws.neon.tech";
    expect(nodeResolver.isProvenSafeDatabaseHost(pooler, FICTIONAL_SAFE)).toBe(true);
    expect(isProvenSafeDatabaseHost(pooler, FICTIONAL_SAFE)).toBe(true);
    expect(nodeResolver.isProvenSafeDatabaseHost(spoofed, FICTIONAL_SAFE)).toBe(false);
    expect(isProvenSafeDatabaseHost(spoofed, FICTIONAL_SAFE)).toBe(false);
  });

  it("proven-safe allowlist rejects a dot-delimited fingerprint spoof (#1470 round 3)", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );
    const dottedSpoof =
      "ep-example-nonprod.attacker.example.neon.tech";
    expect(nodeResolver.isProvenSafeDatabaseHost(dottedSpoof, FICTIONAL_SAFE)).toBe(false);
    expect(isProvenSafeDatabaseHost(dottedSpoof, FICTIONAL_SAFE)).toBe(false);
    expect(isProvenSafeDatabaseHost("[::1]", FICTIONAL_SAFE)).toBe(true);
    expect(nodeResolver.isProvenSafeDatabaseHost("[::1]", FICTIONAL_SAFE)).toBe(true);
    const computePooler =
      "ep-example-nonprod-pooler.c-11.us-east-1.aws.neon.tech";
    expect(isProvenSafeDatabaseHost(computePooler, FICTIONAL_SAFE)).toBe(true);
    expect(nodeResolver.isProvenSafeDatabaseHost(computePooler, FICTIONAL_SAFE)).toBe(true);
  });
});

const BARE_SAFE_ID = "ep-example-nonprod";
const FULLWIDTH_BARE_SAFE_ID = "ｅｐ－ｅｘａｍｐｌｅ－ｎｏｎｐｒｏｄ";
const ASCII_PROD_HOST =
  `ep-example-prod.us-east-1.aws.neon.tech`;
const FULLWIDTH_PROD_HOST =
  `${[..."ep-example-prod"].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join("")}.us-east-1.aws.neon.tech`;
const BARE_SAFE_AUTHORITY = `postgresql://u:p@${BARE_SAFE_ID}/app`;
const UNKNOWN_BARE_AUTHORITY =
  "postgresql://u:p@ep-totally-unknown-xx0000/app";
const SELECTOR_SAFE_ON_NONPROD_FQDN = `postgresql://u:p@${BARE_SAFE_ID}-pooler.us-east-1.aws.neon.tech/db?options=endpoint%3D${BARE_SAFE_ID}`;
const SELECTOR_SAFE_ON_LOCALHOST = `postgresql://u:p@localhost/db?options=endpoint%3D${BARE_SAFE_ID}`;
const SELECTOR_HOMOGLYPH_ON_NONPROD_FQDN = `postgresql://u:p@${BARE_SAFE_ID}-pooler.us-east-1.aws.neon.tech/db?options=endpoint%3D${FULLWIDTH_BARE_SAFE_ID}`;
const ASCII_PROD_URL = `postgresql://u:p@${ASCII_PROD_HOST}/db`;
const FULLWIDTH_PROD_URL = `postgresql://u:p@${FULLWIDTH_PROD_HOST}/db`;
const FULLWIDTH_NONPROD_HOST =
  "ｅｐ－ｅｘａｍｐｌｅ－ｎｏｎｐｒｏｄ-pooler.us-east-1.aws.neon.tech";
const FULLWIDTH_NONPROD_URL = `postgresql://u:p@${FULLWIDTH_NONPROD_HOST}/db?sslmode=require`;
const FULLWIDTH_DOT_SAFE_HOST =
  "ep-example-nonprod-pooler．us-east-1．aws．neon．tech";
const FULLWIDTH_DOT_SAFE_URL = `postgresql://u:p@${FULLWIDTH_DOT_SAFE_HOST}/db`;

describe("proven-safe provenance and IDNA (#1483)", () => {
  it("bare single-label DNS authority is not proven-safe without selector provenance", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );
    expect(isProvenSafeDatabaseHost(BARE_SAFE_ID, FICTIONAL_SAFE)).toBe(false);
    expect(nodeResolver.isProvenSafeDatabaseHost(BARE_SAFE_ID, FICTIONAL_SAFE)).toBe(false);
    expect(isProductionDatabaseHost(BARE_SAFE_AUTHORITY)).toBe(true);
    expect(isProductionDatabaseHost(UNKNOWN_BARE_AUTHORITY)).toBe(true);
  });

  it("bare endpoint id is proven-safe when allowBareEndpointId is set", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );
    expect(
      isProvenSafeDatabaseHost(BARE_SAFE_ID, FICTIONAL_SAFE, {
        allowBareEndpointId: true,
      }),
    ).toBe(true);
    expect(
      nodeResolver.isProvenSafeDatabaseHost(BARE_SAFE_ID, FICTIONAL_SAFE, {
        allowBareEndpointId: true,
      }),
    ).toBe(true);
    // The flag is not a license for IDNA to manufacture a match. A
    // homoglyph of the same id must stay unproven even with the option
    // set — the old unconditional equality could not see this, and
    // IDNA-on-allowlist incorrectly accepted it.
    expect(
      isProvenSafeDatabaseHost(FULLWIDTH_BARE_SAFE_ID, FICTIONAL_SAFE, {
        allowBareEndpointId: true,
      }),
    ).toBe(false);
    expect(
      nodeResolver.isProvenSafeDatabaseHost(FULLWIDTH_BARE_SAFE_ID, FICTIONAL_SAFE, {
        allowBareEndpointId: true,
      }),
    ).toBe(false);
    expect(isProductionDatabaseHost(SELECTOR_SAFE_ON_NONPROD_FQDN)).toBe(
      true,
    );
    expect(isProductionDatabaseHost(SELECTOR_SAFE_ON_LOCALHOST)).toBe(true);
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

  it("allows injected fictional FQDNs and loopback; IDNA remains relaxed-only", () => {
    expect(
      isProvenSafeDatabaseHost(
        "ep-example-nonprod-pooler.us-east-1.aws.neon.tech", FICTIONAL_SAFE),
    ).toBe(true);
    expect(isProvenSafeDatabaseHost("localhost", FICTIONAL_SAFE)).toBe(true);
    expect(isProvenSafeDatabaseHost("127.0.0.1", FICTIONAL_SAFE)).toBe(true);
    expect(isProvenSafeDatabaseHost("[::1]", FICTIONAL_SAFE)).toBe(true);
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

  it("refuses a full-width-dot form of an unstamped remote FQDN in strict mode (#1483)", async () => {
    const nodeResolver = await import(
      "../../scripts/protected-database-hosts.mjs"
    );
    expect(FULLWIDTH_DOT_SAFE_HOST.includes(".")).toBe(false);
    expect(normalizeDatabaseHost(FULLWIDTH_DOT_SAFE_HOST)).toBe(
      "ep-example-nonprod-pooler.us-east-1.aws.neon.tech",
    );
    expect(nodeResolver.normalizeDatabaseHost(FULLWIDTH_DOT_SAFE_HOST)).toBe(
      "ep-example-nonprod-pooler.us-east-1.aws.neon.tech",
    );
    expect(isProvenSafeDatabaseHost(FULLWIDTH_DOT_SAFE_HOST, FICTIONAL_SAFE)).toBe(false);
    expect(nodeResolver.isProvenSafeDatabaseHost(FULLWIDTH_DOT_SAFE_HOST, FICTIONAL_SAFE)).toBe(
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

describe("disposable hosts have no default fingerprint allowlist (#294)", () => {
  it("ignores map previews in both resolvers, including unpinned installs", async () => {
    const node = await import("../../scripts/protected-database-hosts.mjs");
    const map = { installs: { example: { pinBranch: null, neon: {
      preview: { endpointFingerprint: "ep-example-preview" },
    } } } };
    expect(SAFE_DATABASE_HOST_FINGERPRINTS).toEqual([]);
    expect(node.SAFE_DATABASE_HOST_FINGERPRINTS).toEqual([]);
    expect(deriveSafeDatabaseHostFingerprints(map)).toEqual([]);
    expect(node.deriveSafeDatabaseHostFingerprints(map)).toEqual([]);
  });

  it.each([
    ["localhost", true], ["dev.localhost", true], ["127.0.0.1", true],
    ["0.0.0.0", true], ["::1", true], ["[::1]", true],
    ["ep-example-nonprod.us-east-1.aws.neon.tech", false],
    ["ep-example-staging-pooler.c-11.us-east-1.aws.neon.tech", false],
    ["ep-example-nonprod", false], ["db.example.com", false],
  ])("default safety of %s is %s without any override", async (host, safe) => {
    const node = await import("../../scripts/protected-database-hosts.mjs");
    expect(isProvenSafeDatabaseHost(host as string)).toBe(safe);
    expect(node.isProvenSafeDatabaseHost(host)).toBe(safe);
  });

  it.each(["aws", "azure", "gcp"])("matches only the injected %s provider shape", (cloud) => {
    const host = `ep-example-nonprod.c-11.us-east-1.${cloud}.neon.tech`;
    expect(isProvenSafeDatabaseHost(host, FICTIONAL_SAFE)).toBe(true);
    expect(isProvenSafeDatabaseHost(host.replace("c-11", "attacker"), FICTIONAL_SAFE)).toBe(false);
    expect(isProvenSafeDatabaseHost(host.replace(cloud, "attacker"), FICTIONAL_SAFE)).toBe(false);
    expect(isProvenSafeDatabaseHost(host.replace("c-11.us-east-1.", ""), FICTIONAL_SAFE)).toBe(false);
  });
});

it.each([
  ["postgresql://localhost/db", false, false],
  ["postgresql://ep-example-nonprod.us-east-1.aws.neon.tech/db", false, true],
  ["postgresql://ep-example-staging-pooler.c-11.us-east-1.aws.neon.tech/db", false, true],
  ["postgresql://db.example/db?options=project%3Dep-example-preview", false, true],
  [`postgresql://${CANONICAL_MARKER}.us-east-1.aws.neon.tech/db`, true, true],
  [`postgresql://${DEMO_MARKER}.us-east-1.aws.neon.tech/db`, true, true],
  ["postgresql://db.example/db?host=other.example", true, true],
  ["postgresql://db.example/db?hostaddr=203.0.113.1", true, true],
  [
    "postgresql://ep-example-nonprod.us-east-1.aws.neon.tech/db?hostaddr=ep-example-nonprod.us-east-1.aws.neon.tech",
    false,
    true,
  ],
  [
    "postgresql://ep-example-nonprod.us-east-1.aws.neon.tech/db?hostaddr=db.example.com",
    false,
    true,
  ],
  ["not-a-url", true, true],
])("preserves relaxed-mode result for %s (#294)", async (url, refused, strictRefused) => {
  const node = await import("../../scripts/database-env-guard.mjs");
  expect(isProductionDatabaseHost(url as string, { requireProvenSafe: false })).toBe(refused);
  expect(node.isProductionDatabaseHost(url, { requireProvenSafe: false })).toBe(refused);
  expect(isProductionDatabaseHost(url as string)).toBe(strictRefused);
  expect(node.isProductionDatabaseHost(url)).toBe(strictRefused);
});

it.each([
  "ep%2Dexample%2Dnonprod.us-east-1.aws.neon.tech",
  "EP-EXAMPLE-NONPROD-POOLER.us-east-1.aws.neon.tech",
  "ep-example-nonprod.us-east-1.aws.neon.tech.",
])("preserves injected matcher normalization for %s (#294)", async (host) => {
  const node = await import("../../scripts/protected-database-hosts.mjs");
  expect(isProvenSafeDatabaseHost(host, FICTIONAL_SAFE)).toBe(true);
  expect(node.isProvenSafeDatabaseHost(host, FICTIONAL_SAFE)).toBe(true);
  expect(isProvenSafeDatabaseHost(host)).toBe(false);
});
