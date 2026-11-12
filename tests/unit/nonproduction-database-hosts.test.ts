/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ALL_PRODUCTION_ENDPOINT_FINGERPRINTS,
  SAFE_DATABASE_HOST_FINGERPRINTS,
  resolveNonproductionDatabaseHostFingerprints,
  resolveSafeDatabaseHostFingerprints,
} from "@/lib/protected-database-hosts";
import { isProductionDatabaseHost } from "@/lib/database-url";

// Fictional endpoints: a self-hoster's own staging and production databases.
const STAGING = "ep-quiet-staging-a1b2c3d4";
const OTHER_STAGING = "ep-bright-dev-e5f6a7b8";
const CUSTOMER_PRODUCTION = "ep-steady-prod-c9d0e1f2";

function neonUrl(fingerprint: string, suffix = "-pooler.us-east-2.aws.neon.tech") {
  return `postgresql://app:secret@${fingerprint}${suffix}/neondb?sslmode=require`;
}

const ENV_KEYS = [
  "NONPRODUCTION_DATABASE_HOSTS",
  "PROTECTED_DATABASE_HOSTS",
  "VERCEL_ENV",
  "NEXT_PUBLIC_APP_ENV",
] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("NONPRODUCTION_DATABASE_HOSTS (#31)", () => {
  it("refuses a customer's remote database by default", () => {
    expect(resolveNonproductionDatabaseHostFingerprints({})).toEqual([]);
    expect(isProductionDatabaseHost(neonUrl(STAGING))).toBe(true);
    expect(isProductionDatabaseHost(neonUrl(CUSTOMER_PRODUCTION))).toBe(true);
  });

  it("lets a deployment mark its own staging endpoint safe, and nothing else", () => {
    process.env.NONPRODUCTION_DATABASE_HOSTS = ` ${STAGING} , ${OTHER_STAGING.toUpperCase()} `;

    expect(resolveNonproductionDatabaseHostFingerprints()).toEqual([STAGING, OTHER_STAGING]);
    expect(isProductionDatabaseHost(neonUrl(STAGING))).toBe(false);
    expect(isProductionDatabaseHost(neonUrl(STAGING, ".us-east-2.aws.neon.tech"))).toBe(false);
    expect(isProductionDatabaseHost(neonUrl(OTHER_STAGING))).toBe(false);
    // An undeclared database is still refused.
    expect(isProductionDatabaseHost(neonUrl(CUSTOMER_PRODUCTION))).toBe(true);
  });

  it("only adds to the committed allowlist", () => {
    process.env.NONPRODUCTION_DATABASE_HOSTS = STAGING;

    const safe = resolveSafeDatabaseHostFingerprints();
    for (const fingerprint of SAFE_DATABASE_HOST_FINGERPRINTS) {
      expect(safe).toContain(fingerprint);
    }
    expect(safe).toContain(STAGING);
  });

  it("ignores entries that are not bare Neon endpoint fingerprints", () => {
    process.env.NONPRODUCTION_DATABASE_HOSTS = [
      `${STAGING}.us-east-2.aws.neon.tech`,
      neonUrl(STAGING),
      "*",
      "ep-*",
      "neon.tech",
      "db.example.org",
      "ep-",
      "ep--double",
      "ep-trailing-",
    ].join(",");

    expect(resolveNonproductionDatabaseHostFingerprints()).toEqual([]);
    expect(isProductionDatabaseHost(neonUrl(STAGING))).toBe(true);
  });

  it("never marks a production fingerprint safe", () => {
    const production = ALL_PRODUCTION_ENDPOINT_FINGERPRINTS[0];
    process.env.NONPRODUCTION_DATABASE_HOSTS = `${production},${STAGING}`;

    expect(resolveNonproductionDatabaseHostFingerprints()).toEqual([STAGING]);
    expect(isProductionDatabaseHost(neonUrl(production))).toBe(true);
  });

  it("never marks a host listed in PROTECTED_DATABASE_HOSTS safe, in either direction", () => {
    process.env.PROTECTED_DATABASE_HOSTS = `${CUSTOMER_PRODUCTION}-pooler.us-east-2.aws.neon.tech`;
    process.env.NONPRODUCTION_DATABASE_HOSTS = `${CUSTOMER_PRODUCTION},${STAGING}`;

    expect(resolveNonproductionDatabaseHostFingerprints()).toEqual([STAGING]);
    expect(isProductionDatabaseHost(neonUrl(CUSTOMER_PRODUCTION))).toBe(true);

    process.env.PROTECTED_DATABASE_HOSTS = "ep-steady";
    expect(resolveNonproductionDatabaseHostFingerprints()).toEqual([STAGING]);
  });

  it.each([
    ["VERCEL_ENV", "production"],
    ["NEXT_PUBLIC_APP_ENV", "production"],
  ] as const)("is ignored when %s=%s", (key, value) => {
    process.env.NONPRODUCTION_DATABASE_HOSTS = STAGING;
    process.env[key] = value;

    expect(resolveNonproductionDatabaseHostFingerprints()).toEqual([]);
    expect(isProductionDatabaseHost(neonUrl(STAGING))).toBe(true);
  });

  it("does not let a declared fingerprint vouch for a spoofed hostname", () => {
    process.env.NONPRODUCTION_DATABASE_HOSTS = STAGING;

    for (const host of [
      `${STAGING}.attacker.example.neon.tech`,
      `${STAGING}-anything.us-east-2.aws.neon.tech`,
      `${STAGING}.us-east-2.aws.neon.tech.attacker.example`,
      `${STAGING}`,
    ]) {
      expect(
        isProductionDatabaseHost(`postgresql://app:secret@${host}/neondb?sslmode=require`),
      ).toBe(true);
    }
  });
});

describe("NONPRODUCTION_DATABASE_HOSTS lockstep with scripts/ (#31)", () => {
  const envs: Record<string, string | undefined>[] = [
    {},
    { NONPRODUCTION_DATABASE_HOSTS: `${STAGING},${OTHER_STAGING}` },
    { NONPRODUCTION_DATABASE_HOSTS: `${STAGING},db.example.org,ep-*` },
    {
      NONPRODUCTION_DATABASE_HOSTS: `${CUSTOMER_PRODUCTION},${STAGING}`,
      PROTECTED_DATABASE_HOSTS: CUSTOMER_PRODUCTION,
    },
    { NONPRODUCTION_DATABASE_HOSTS: STAGING, VERCEL_ENV: "production" },
    { NONPRODUCTION_DATABASE_HOSTS: STAGING, NEXT_PUBLIC_APP_ENV: "production" },
  ];

  it("TypeScript and Node resolve the same proven-safe set", async () => {
    const node = await import("../../scripts/protected-database-hosts.mjs");
    for (const env of envs) {
      expect(node.resolveNonproductionDatabaseHostFingerprints(env)).toEqual(
        resolveNonproductionDatabaseHostFingerprints(env),
      );
      expect(node.resolveSafeDatabaseHostFingerprints(env)).toEqual(
        resolveSafeDatabaseHostFingerprints(env),
      );
    }
  });

  it("the seed's guard honours the variable the same way", async () => {
    const guard = await import("../../scripts/database-env-guard.mjs");
    expect(guard.isProductionDatabaseHost(neonUrl(STAGING))).toBe(true);

    process.env.NONPRODUCTION_DATABASE_HOSTS = STAGING;
    expect(guard.isProductionDatabaseHost(neonUrl(STAGING))).toBe(false);
    expect(guard.isProductionDatabaseHost(neonUrl(CUSTOMER_PRODUCTION))).toBe(true);

    process.env.VERCEL_ENV = "production";
    expect(guard.isProductionDatabaseHost(neonUrl(STAGING))).toBe(true);
  });
});
