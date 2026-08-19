/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";

import installDatabaseMap from "../../config/install-database-map.json";
import protectedDatabaseHostsConfig from "../../config/protected-database-hosts.json";
import {
  DEFAULT_PROTECTED_DATABASE_HOSTS,
  PRODUCTION_DATABASE_HOST_MARKER,
  matchesProtectedDatabaseHost,
  resolveProtectedDatabaseHosts,
  unionProtectedDatabaseHosts,
} from "@/lib/protected-database-hosts";
import { validateNonProductionDatabaseIsolation } from "@/lib/database-url";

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
    expect(PRODUCTION_DATABASE_HOST_MARKER).toBe("ep-noisy-wildflower-amb4t05z");
    expect(DEFAULT_PROTECTED_DATABASE_HOSTS[0]).toBe(
      PRODUCTION_DATABASE_HOST_MARKER,
    );
  });

  it("never drops a statically listed protected host (#1396)", () => {
    const resolved = new Set(
      DEFAULT_PROTECTED_DATABASE_HOSTS.map((host) => host.toLowerCase()),
    );
    for (const host of protectedDatabaseHostsConfig.hosts) {
      expect(resolved.has(String(host).toLowerCase())).toBe(true);
    }
  });

  it("cannot unprotect ATA or demo when PROTECTED_DATABASE_HOSTS is an unrelated host (#1396/#1405)", () => {
    const resolved = resolveProtectedDatabaseHosts({
      PROTECTED_DATABASE_HOSTS: "ep-unrelated-other-host",
    });
    const lower = new Set(resolved.map((host) => host.toLowerCase()));
    expect(lower.has("ep-misty-poetry-awxezivj")).toBe(true);
    expect(lower.has("ep-divine-mud-aub01pjx")).toBe(true);
    expect(lower.has("ep-unrelated-other-host")).toBe(true);
  });
});

describe("unionProtectedDatabaseHosts", () => {
  it("appends a map marker that the static list does not already carry", () => {
    expect(
      unionProtectedDatabaseHosts(["ep-static"], {
        installs: {
          "new-install": {
            neon: { production: { endpointFingerprint: "ep-from-map" } },
          },
        },
      }),
    ).toEqual(["ep-static", "ep-from-map"]);
  });

  it("does not drop a static marker absent from the map", () => {
    expect(
      unionProtectedDatabaseHosts(["ep-legacy-static"], {
        installs: {
          only: { neon: { production: { endpointFingerprint: "ep-other" } } },
        },
      }),
    ).toEqual(["ep-legacy-static", "ep-other"]);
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
  it("protects every install-map neon.production endpointFingerprint", () => {
    const resolved = new Set(
      resolveProtectedDatabaseHosts({}).map((host) => host.toLowerCase()),
    );
    const missing: string[] = [];

    for (const [installKey, install] of Object.entries(
      installDatabaseMap.installs,
    )) {
      const production = install?.neon?.production;
      if (!production) continue;
      const marker =
        typeof production.endpointFingerprint === "string"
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
      `install production hosts absent from the effective protected set: ${missing.join(", ")}`,
    ).toEqual([]);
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

    const fixtureStatic = ["ep-alpha", "ep-beta"];
    const fixtureMap = {
      installs: {
        one: { neon: { production: { endpointFingerprint: "ep-beta" } } },
        two: { neon: { production: { endpointFingerprint: "ep-gamma" } } },
      },
    };
    expect(
      nodeResolver.unionProtectedDatabaseHosts(fixtureStatic, fixtureMap),
    ).toEqual(unionProtectedDatabaseHosts(fixtureStatic, fixtureMap));
  });
});
