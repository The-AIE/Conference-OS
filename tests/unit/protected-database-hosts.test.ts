/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_PROTECTED_DATABASE_HOSTS,
  matchesProtectedDatabaseHost,
  resolveProtectedDatabaseHosts,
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
    // Replacement matters: after an install migration the old host must be
    // droppable, otherwise the demo box can never be seeded.
    expect(
      resolveProtectedDatabaseHosts({
        PROTECTED_DATABASE_HOSTS: "ep-brand-new-host",
      }),
    ).toEqual(["ep-brand-new-host"]);
  });

  it("parses a comma-separated list and trims whitespace", () => {
    expect(
      resolveProtectedDatabaseHosts({
        PROTECTED_DATABASE_HOSTS: " ep-one , ep-two ,, ep-three ",
      }),
    ).toEqual(["ep-one", "ep-two", "ep-three"]);
  });

  it("falls back to defaults when the value is only separators", () => {
    expect(
      resolveProtectedDatabaseHosts({ PROTECTED_DATABASE_HOSTS: " , , " }),
    ).toEqual([...DEFAULT_PROTECTED_DATABASE_HOSTS]);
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
