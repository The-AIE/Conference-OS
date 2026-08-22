/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for the production-host guards on seed-organization.ts and
 * seed-orbital-summit-2026.ts (issue #1268).
 *
 * Both scripts now delegate host matching to isProductionDatabaseHost from
 * scripts/database-env-guard.mjs (canonical config/protected-database-hosts.json).
 * These cases prove: (a) ATA production is refused without SEED_FORCE, (b)
 * SEED_FORCE=1 allows it, (c) a non-protected host is never refused.
 *
 * "A test that still passes with the guard deleted is not a test" — each
 * assertion fails if isForbiddenProductionHost stops consulting the
 * protected-host list (e.g. always returns false).
 *
 * NEVER connects to a real database. Both scripts call main() on import;
 * process.exit / Prisma / console are stubbed so import stays offline.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const prismaMocks = vi.hoisted(() => ({
  disconnect: vi.fn().mockResolvedValue(undefined),
  findFirst: vi.fn().mockResolvedValue(null),
  findUnique: vi.fn().mockResolvedValue(null),
  count: vi.fn().mockResolvedValue(0),
  create: vi.fn().mockResolvedValue({ id: "x" }),
  update: vi.fn().mockResolvedValue({ id: "x" }),
  deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
  groupBy: vi.fn().mockResolvedValue([]),
}));

function prismaDelegate() {
  return new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "$disconnect") return prismaMocks.disconnect;
        if (prop === "$transaction") {
          return async (fn: (tx: unknown) => Promise<unknown>) =>
            fn(prismaDelegate());
        }
        // Every model gets no-op query methods so main() never touches Neon.
        return new Proxy(
          {},
          {
            get(_t2, method) {
              if (method === "findUnique" || method === "findFirst") {
                return prismaMocks.findUnique;
              }
              if (method === "count") return prismaMocks.count;
              if (method === "create") return prismaMocks.create;
              if (method === "update") return prismaMocks.update;
              if (method === "deleteMany") return prismaMocks.deleteMany;
              if (method === "groupBy") return prismaMocks.groupBy;
              if (method === "findMany") {
                return vi.fn().mockResolvedValue([]);
              }
              return vi.fn().mockResolvedValue(undefined);
            },
          }
        );
      },
    }
  );
}

vi.mock("@/lib/prisma-factory", () => ({
  createPrismaClient: () => prismaDelegate(),
}));

vi.mock("dotenv", () => ({
  config: () => ({ parsed: {} }),
}));

const MARKER_NOISY = "ep-noisy-wildflower-amb4t05z";
const MARKER_ATA = "ep-misty-poetry-awxezivj";

const PROD_NOISY = `postgresql://user:pass@${MARKER_NOISY}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const ATA_URL = `postgresql://user:pass@${MARKER_ATA}-pooler.c-12.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const NONPROD_URL =
  "postgresql://user:pass@ep-little-sound-avxpucoh-pooler.c-11.us-east-1.aws.neon.tech/neondb?sslmode=require";

let orgIsForbidden: (
  databaseUrl: string | undefined,
  seedForce: string | undefined
) => boolean;
let orbitalIsForbidden: (
  databaseUrl: string | undefined,
  seedForce: string | undefined
) => boolean;
let orbitalAssert: (
  databaseUrl?: string | undefined,
  seedForce?: string | undefined,
  exitFn?: (code: number) => void
) => void;

let exitSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;
let errSpy: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  // Scripts invoke main() at module scope; keep that offline.
  exitSpy = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as never);
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  process.env.DATABASE_URL = NONPROD_URL;
  delete process.env.SEED_FORCE;
  process.argv = process.argv.filter((a) => a !== "--apply");

  const org = await import("../../scripts/seed-organization");
  orgIsForbidden = org.isForbiddenProductionHost;

  const orbital = await import("../../scripts/seed-orbital-summit-2026");
  orbitalIsForbidden = orbital.isForbiddenProductionHost;
  orbitalAssert = orbital.assertNotProductionDatabase;

  // Let imported main() promises settle under the exit spy.
  await new Promise((r) => setTimeout(r, 50));
});

afterAll(() => {
  exitSpy.mockRestore();
  logSpy.mockRestore();
  errSpy.mockRestore();
});

function assertGuardMatrix(
  isForbidden: (
    databaseUrl: string | undefined,
    seedForce: string | undefined
  ) => boolean
) {
  // (a) ATA production refused without SEED_FORCE — the #1268 bug.
  expect(isForbidden(ATA_URL, undefined)).toBe(true);
  expect(isForbidden(ATA_URL, "")).toBe(true);
  expect(isForbidden(ATA_URL, "0")).toBe(true);

  // Primary conference-os production still refused.
  expect(isForbidden(PROD_NOISY, undefined)).toBe(true);

  // (b) SEED_FORCE=1 allows protected hosts through.
  expect(isForbidden(ATA_URL, "1")).toBe(false);
  expect(isForbidden(PROD_NOISY, "1")).toBe(false);

  // (c) Non-protected host never refused.
  expect(isForbidden(NONPROD_URL, undefined)).toBe(false);
  expect(isForbidden(NONPROD_URL, "1")).toBe(false);

  // Missing / empty: never refuse (no database configured).
  expect(isForbidden(undefined, undefined)).toBe(false);
  // Present-but-unparseable cannot be proven safe — refuse (#1484).
  expect(isForbidden("not-a-url", undefined)).toBe(true);
}

describe("seed-organization isForbiddenProductionHost (#1268)", () => {
  it("refuses ATA + noisy-wildflower without SEED_FORCE; allows override and nonprod", () => {
    assertGuardMatrix(orgIsForbidden);
  });
});

describe("seed-orbital-summit-2026 isForbiddenProductionHost (#1268)", () => {
  it("refuses ATA + noisy-wildflower without SEED_FORCE; allows override and nonprod", () => {
    assertGuardMatrix(orbitalIsForbidden);
  });

  it("assertNotProductionDatabase exits(1) on ATA production without SEED_FORCE", () => {
    const exitFn = vi.fn();
    orbitalAssert(ATA_URL, undefined, exitFn);
    expect(exitFn).toHaveBeenCalledWith(1);
  });

  it("assertNotProductionDatabase does not exit on ATA when SEED_FORCE=1", () => {
    const exitFn = vi.fn();
    orbitalAssert(ATA_URL, "1", exitFn);
    expect(exitFn).not.toHaveBeenCalled();
  });

  it("assertNotProductionDatabase does not exit on non-prod host", () => {
    const exitFn = vi.fn();
    orbitalAssert(NONPROD_URL, undefined, exitFn);
    expect(exitFn).not.toHaveBeenCalled();
  });
});
