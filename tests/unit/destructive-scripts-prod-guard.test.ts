/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { PROD_ENDPOINT, DEMO_ENDPOINT } from "../fixtures/operator-identifiers.mjs";


/**
 * #1481 — listed destructive scripts must delegate to the shared hardened
 * production-DB guard. Pins both defects per script:
 *
 *   A. the `?host=` redirect that `new URL().hostname` misreads as nonprod
 *   B. honest demo production (`${DEMO_ENDPOINT}`), omitted from the
 *      migrate-deploy protected set
 *
 * Also pins fail-closed on present-but-unparseable DATABASE_URL, and
 * source-scans the listed files so a hand-rolled `matchesProtectedDatabaseHost`
 * cannot sneak back.
 *
 * NEVER connects to a real database.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma-factory", () => ({
  createPrismaClient: vi.fn(() => {
    throw new Error("destructive-scripts-prod-guard tests must not open Prisma");
  }),
}));

import { isForbiddenProductionHost as seedIsForbidden } from "../../prisma/seed";
import { isForbiddenProductionHost as seedDemoIsForbidden } from "../../scripts/seed-demo";
import { isForbiddenProductionHost as fieldEncryptionIsForbidden } from "../../scripts/backfill-field-encryption";
import { isForbiddenProductionHost as dedupeIsForbidden } from "../../scripts/dedupe-virtual-registration-session-email";
import { isForbiddenProductionHost as siteIntegrationIsForbidden } from "../../scripts/backfill-site-integration-settings";
import { isForbiddenProductionHost as slackWebhookIsForbidden } from "../../scripts/backfill-slack-webhook-encryption";
import { isForbiddenProductionHost as purgeSeededEventsIsForbidden } from "../../scripts/purge-seeded-events";

const DEMO_PROD_URL =
  `postgresql://u:p@${DEMO_ENDPOINT}-pooler.us-east-2.aws.neon.tech/db`;
const HOST_REDIRECT_URL =
  `postgresql://u:p@ep-example-nonprod-pooler.us-east-2.aws.neon.tech/conferenceos?sslmode=require&host=${PROD_ENDPOINT}-pooler.us-east-2.aws.neon.tech`;
const NONPROD_URL =
  "postgresql://u:p@localhost/conferenceos?sslmode=require";

const SCRIPTS: Array<{
  name: string;
  sourcePath: string;
  isForbidden: (
    databaseUrl: string | undefined,
    force: string | undefined,
  ) => boolean;
}> = [
  {
    name: "prisma/seed.ts",
    sourcePath: "prisma/seed.ts",
    isForbidden: seedIsForbidden,
  },
  {
    name: "scripts/seed-demo.ts",
    sourcePath: "scripts/seed-demo.ts",
    isForbidden: seedDemoIsForbidden,
  },
  {
    name: "scripts/backfill-field-encryption.ts",
    sourcePath: "scripts/backfill-field-encryption.ts",
    isForbidden: fieldEncryptionIsForbidden,
  },
  {
    name: "scripts/dedupe-virtual-registration-session-email.ts",
    sourcePath: "scripts/dedupe-virtual-registration-session-email.ts",
    isForbidden: dedupeIsForbidden,
  },
  {
    name: "scripts/backfill-site-integration-settings.ts",
    sourcePath: "scripts/backfill-site-integration-settings.ts",
    isForbidden: siteIntegrationIsForbidden,
  },
  {
    name: "scripts/backfill-slack-webhook-encryption.ts",
    sourcePath: "scripts/backfill-slack-webhook-encryption.ts",
    isForbidden: slackWebhookIsForbidden,
  },
  {
    name: "scripts/purge-seeded-events.ts",
    sourcePath: "scripts/purge-seeded-events.ts",
    isForbidden: purgeSeededEventsIsForbidden,
  },
];

type GuardedScript = (typeof SCRIPTS)[number];

const SCRIPTS_BY_NAME: Record<string, GuardedScript> = Object.fromEntries(
  SCRIPTS.map((script) => [script.name, script]),
);

function assertSharedGuardContract(script: GuardedScript) {
  it.each(["ep-example-nonprod", "ep-example-staging"])("refuses unstamped %s through every parser path (#294)", (id) => {
    for (const url of [
      `postgresql://${id}.us-east-1.aws.neon.tech/db`,
      `postgresql://${id}-pooler.c-11.us-east-1.aws.neon.tech/db`,
      `postgresql://${id}/db`,
      `postgresql://localhost/db?options=endpoint%3D${id}`,
      `postgresql://localhost/db?options=project%3D${id}`,
    ]) {
      expect(script.isForbidden(url, undefined)).toBe(true);
      expect(script.isForbidden(url, "1")).toBe(false);
    }
  });

  it("refuses demo production without the force override", () => {
    expect(script.isForbidden(DEMO_PROD_URL, undefined)).toBe(true);
    expect(script.isForbidden(DEMO_PROD_URL, "")).toBe(true);
    expect(script.isForbidden(DEMO_PROD_URL, "0")).toBe(true);
    expect(script.isForbidden(DEMO_PROD_URL, "1")).toBe(false);
  });

  it("refuses the ?host= production redirect without the force override", () => {
    expect(script.isForbidden(HOST_REDIRECT_URL, undefined)).toBe(true);
    expect(script.isForbidden(HOST_REDIRECT_URL, "")).toBe(true);
    expect(script.isForbidden(HOST_REDIRECT_URL, "0")).toBe(true);
    expect(script.isForbidden(HOST_REDIRECT_URL, "1")).toBe(false);
  });

  it("refuses present-but-unparseable DATABASE_URL; missing stays unblocked", () => {
    expect(script.isForbidden("not-a-url", undefined)).toBe(true);
    expect(script.isForbidden(undefined, undefined)).toBe(false);
    expect(script.isForbidden("", undefined)).toBe(false);
    // Whitespace-only is present-but-unparseable: fail closed (#1492).
    expect(script.isForbidden("   ", undefined)).toBe(true);
    expect(script.isForbidden("\t", undefined)).toBe(true);
    expect(script.isForbidden("\n", undefined)).toBe(true);
  });

  it("allows the loopback host", () => {
    expect(script.isForbidden(NONPROD_URL, undefined)).toBe(false);
    expect(script.isForbidden(NONPROD_URL, "1")).toBe(false);
  });
}

describe("destructive scripts share the hardened production-DB guard (#1481)", () => {
  it("every listed script delegates to isProductionDatabaseHost and does not call matchesProtectedDatabaseHost", () => {
    for (const script of SCRIPTS) {
      const source = readFileSync(script.sourcePath, "utf8");
      expect(source, script.name).toMatch(/isProductionDatabaseHost\(/);
      expect(source, script.name).not.toMatch(/matchesProtectedDatabaseHost/);
    }
  });

  describe("prisma/seed.ts", () => {
    assertSharedGuardContract(SCRIPTS_BY_NAME["prisma/seed.ts"]);
  });

  describe("scripts/seed-demo.ts", () => {
    assertSharedGuardContract(SCRIPTS_BY_NAME["scripts/seed-demo.ts"]);
  });

  describe("scripts/backfill-field-encryption.ts", () => {
    assertSharedGuardContract(SCRIPTS_BY_NAME["scripts/backfill-field-encryption.ts"]);
  });

  describe("scripts/dedupe-virtual-registration-session-email.ts", () => {
    assertSharedGuardContract(
      SCRIPTS_BY_NAME["scripts/dedupe-virtual-registration-session-email.ts"],
    );
  });

  describe("scripts/backfill-site-integration-settings.ts", () => {
    assertSharedGuardContract(
      SCRIPTS_BY_NAME["scripts/backfill-site-integration-settings.ts"],
    );
  });

  describe("scripts/backfill-slack-webhook-encryption.ts", () => {
    assertSharedGuardContract(
      SCRIPTS_BY_NAME["scripts/backfill-slack-webhook-encryption.ts"],
    );
  });

  describe("scripts/purge-seeded-events.ts", () => {
    assertSharedGuardContract(
      SCRIPTS_BY_NAME["scripts/purge-seeded-events.ts"],
    );
  });
});
