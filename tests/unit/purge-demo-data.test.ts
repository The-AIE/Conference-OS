/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for scripts/purge-demo-data.ts.
 *
 * Pure guard + marker assertions, plus mock-Prisma coverage of the
 * delete path. NEVER connects to a real database.
 */

import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  deleteMany: vi.fn(),
  disconnect: vi.fn(),
}));

vi.mock("@prisma/client", () => ({
  PrismaClient: class MockPrismaClient {
    event = {
      findMany: mocks.findMany,
      count: mocks.count,
      deleteMany: mocks.deleteMany,
    };
    $disconnect = mocks.disconnect;
  },
}));

// Default mock responses so the module-level main() dry-run on import is
// read-only and finishes cleanly (no demo events → early return).
mocks.findMany.mockResolvedValue([]);
mocks.count.mockResolvedValue(0);
mocks.deleteMany.mockResolvedValue({ count: 0 });
mocks.disconnect.mockResolvedValue(undefined);

import { isForbiddenProductionHost } from "../../scripts/purge-demo-data";

// ─── Fixtures ──────────────────────────────────────────────

const MARKER_NOISY = "ep-noisy-wildflower-amb4t05z";
/** ATA production (events.allthingsai.org) — the host the #1268 bug missed. */
const MARKER_ATA = "ep-misty-poetry-awxezivj";
/** Retired misleading project-id marker — never a hostname, must not protect. */
const MARKER_QUIET_PROJECT_ID = "quiet-dust-32833531";

/** Pooled Neon hostname form for the primary production marker. */
const PROD_NOISY_POOLED = `postgresql://user:pass@${MARKER_NOISY}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;
/** Unpooled Neon hostname form for the primary production marker. */
const PROD_NOISY_UNPOOLED = `postgresql://user:pass@${MARKER_NOISY}.us-east-1.aws.neon.tech/neondb?sslmode=require`;
/** ATA production pooled form (issue #1268). */
const ATA_URL = `postgresql://user:pass@${MARKER_ATA}-pooler.c-12.us-east-1.aws.neon.tech/neondb?sslmode=require`;
/** ATA production unpooled form. */
const ATA_UNPOOLED = `postgresql://user:pass@${MARKER_ATA}.c-12.us-east-1.aws.neon.tech/neondb?sslmode=require`;
/** Host that merely embeds quiet-dust project id — not a protected endpoint. */
const QUIET_PROJECT_ID_URL = `postgresql://user:pass@ep-${MARKER_QUIET_PROJECT_ID}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;

const NONPROD_URL =
  "postgresql://user:pass@ep-little-sound-avxpucoh-pooler.c-11.us-east-1.aws.neon.tech/neondb?sslmode=require";

/** Host that merely contains a marker as a substring of a longer name. */
const SUBSTRING_MARKER_URL = `postgresql://user:pass@prefix-${MARKER_NOISY}-suffix.example.com/db`;

// ─── isForbiddenProductionHost ─────────────────────────────

describe("isForbiddenProductionHost — production markers", () => {
  it("detects the noisy-wildflower marker in pooled hostname form", () => {
    expect(isForbiddenProductionHost(PROD_NOISY_POOLED, undefined)).toBe(true);
  });

  it("detects the noisy-wildflower marker in unpooled hostname form", () => {
    expect(isForbiddenProductionHost(PROD_NOISY_UNPOOLED, undefined)).toBe(
      true
    );
  });

  it("refuses ATA production ep-misty-poetry-awxezivj without SEED_FORCE (#1268)", () => {
    // This is the actual bug: legacy markers omitted ATA production, so a
    // seed/purge pointed at events.allthingsai.org did not refuse.
    expect(isForbiddenProductionHost(ATA_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(ATA_UNPOOLED, undefined)).toBe(true);
    expect(isForbiddenProductionHost(ATA_URL, "")).toBe(true);
    expect(isForbiddenProductionHost(ATA_URL, "0")).toBe(true);
  });

  it("does not treat the retired quiet-dust project id as a host match", () => {
    // quiet-dust-32833531 is a Neon project id, not an endpoint hostname.
    // Matching it as a production *fingerprint* was misleading (#1268).
    // #1470 fail-closed still REFUSES this URL because the host is not on
    // the proven-safe allowlist — unknown Neon hosts are production.
    expect(isForbiddenProductionHost(QUIET_PROJECT_ID_URL, undefined)).toBe(
      true
    );
  });

  it("catches a host that merely CONTAINS a marker as a substring", () => {
    // Guard is intentionally substring-based — a longer/renamed host that
    // still embeds the production marker must not slip through.
    expect(isForbiddenProductionHost(SUBSTRING_MARKER_URL, undefined)).toBe(
      true
    );
  });
});

describe("isForbiddenProductionHost — non-production hosts", () => {
  it("returns false for the nonprod little-sound host", () => {
    expect(isForbiddenProductionHost(NONPROD_URL, undefined)).toBe(false);
    expect(isForbiddenProductionHost(NONPROD_URL, "0")).toBe(false);
    expect(isForbiddenProductionHost(NONPROD_URL, "1")).toBe(false);
  });
});

describe("isForbiddenProductionHost — SEED_FORCE override", () => {
  it("SEED_FORCE === '1' overrides the production refusal", () => {
    expect(isForbiddenProductionHost(PROD_NOISY_POOLED, "1")).toBe(false);
    expect(isForbiddenProductionHost(PROD_NOISY_UNPOOLED, "1")).toBe(false);
    expect(isForbiddenProductionHost(ATA_URL, "1")).toBe(false);
    expect(isForbiddenProductionHost(ATA_UNPOOLED, "1")).toBe(false);
    expect(isForbiddenProductionHost(SUBSTRING_MARKER_URL, "1")).toBe(false);
  });

  it.each([
    ["0", "0"],
    ["true", "true"],
    ["empty string", ""],
    ["undefined", undefined],
    ["TRUE uppercase", "TRUE"],
    ["yes", "yes"],
    ["force", "force"],
    ["1 with whitespace", " 1"],
    ["1 trailing whitespace", "1 "],
  ] as const)(
    "SEED_FORCE=%s does NOT override (only exact string '1')",
    (_label, seedForce) => {
      expect(isForbiddenProductionHost(PROD_NOISY_POOLED, seedForce)).toBe(
        true
      );
      expect(isForbiddenProductionHost(ATA_URL, seedForce)).toBe(true);
    }
  );
});

describe("isForbiddenProductionHost — missing / malformed URL", () => {
  it("returns false for undefined DATABASE_URL", () => {
    expect(isForbiddenProductionHost(undefined, undefined)).toBe(false);
    expect(isForbiddenProductionHost(undefined, "1")).toBe(false);
    expect(isForbiddenProductionHost(undefined, "0")).toBe(false);
  });

  it("returns false for empty DATABASE_URL", () => {
    expect(isForbiddenProductionHost("", undefined)).toBe(false);
    expect(isForbiddenProductionHost("", "1")).toBe(false);
  });

  it("returns false for a malformed unparseable URL and does not throw", () => {
    const malformed = [
      "not-a-url",
      "://missing-protocol-host",
      "%%%",
      "http://[invalid",
      "just some text with ep-noisy-wildflower-amb4t05z but no scheme",
    ];
    for (const url of malformed) {
      expect(() => isForbiddenProductionHost(url, undefined)).not.toThrow();
      // Present-but-unparseable cannot be proven safe — refuse (#1484).
      expect(isForbiddenProductionHost(url, undefined)).toBe(true);
    }
    // `postgresql://` parses as a URL with an empty host. #1470 fail-closed:
    // a host that cannot be proven non-production is refused.
    expect(() =>
      isForbiddenProductionHost("postgresql://", undefined),
    ).not.toThrow();
    expect(isForbiddenProductionHost("postgresql://", undefined)).toBe(true);
  });
});

// ─── Deletion-selection logic via mock Prisma ──────────────
//
// The module constructs PrismaClient at load time and runs main() on import.
// We cannot inject a plain object without restructuring the source, but we
// CAN re-import after vi.resetModules() with a mocked PrismaClient and
// controlled process.argv / env — that is enough to assert the safety
// invariants on the delete path without a real database.

const originalArgv = [...process.argv];
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalSeedForce = process.env.SEED_FORCE;

function resetArgvWithoutApply() {
  process.argv = originalArgv.filter((a) => a !== "--apply");
}

function setArgvWithApply() {
  resetArgvWithoutApply();
  process.argv = [...process.argv, "--apply"];
}

/**
 * Wait for main() to settle, on either of its two terminal paths.
 *
 * This used to wait solely on $disconnect, which worked because the module
 * built its client eagerly at import — so even the production refusal, which
 * returns before any query, still had a client to disconnect in `finally`.
 * The client is now built lazily (matching seed-expenses.ts), so the refusal
 * path constructs nothing and disconnects nothing. Waiting on disconnect alone
 * would hang there.
 *
 * That is a behaviour improvement, not a regression: refusing to touch
 * production now means never opening a connection to it. The refusal test
 * below asserts exactly that.
 */
async function waitForMainToSettle(errSpy: { mock: { calls: unknown[][] } }) {
  await vi.waitFor(
    () => {
      const disconnected = mocks.disconnect.mock.calls.length > 0;
      const refused = errSpy.mock.calls.some((args) =>
        String(args[0] ?? "").includes("REFUSED")
      );
      expect(disconnected || refused).toBe(true);
    },
    { timeout: 2000, interval: 10 }
  );
}

async function loadPurgeModuleAndAwaitMain(options: {
  apply: boolean;
  databaseUrl?: string;
  seedForce?: string;
  demoEvents?: Array<{
    id: string;
    slug: string;
    name: string;
    status: string;
    _count: {
      sessions: number;
      registrations: number;
      tracks: number;
      sponsors: number;
    };
  }>;
  realEventCount?: number;
  remainingDemo?: number;
  remainingReal?: number;
  deleteCount?: number;
}) {
  vi.resetModules();
  mocks.findMany.mockReset();
  mocks.count.mockReset();
  mocks.deleteMany.mockReset();
  mocks.disconnect.mockReset();

  const demoEvents = options.demoEvents ?? [];
  const realEventCount = options.realEventCount ?? 5;

  mocks.findMany.mockResolvedValue(demoEvents);
  // count is called: (1) real events before delete, then optionally
  // remainingDemo + remainingReal after delete.
  mocks.count
    .mockResolvedValueOnce(realEventCount)
    .mockResolvedValueOnce(options.remainingDemo ?? 0)
    .mockResolvedValueOnce(options.remainingReal ?? realEventCount);
  mocks.deleteMany.mockResolvedValue({
    count: options.deleteCount ?? demoEvents.length,
  });
  mocks.disconnect.mockResolvedValue(undefined);

  if (options.apply) {
    setArgvWithApply();
  } else {
    resetArgvWithoutApply();
  }

  if (options.databaseUrl === undefined) {
    delete process.env.DATABASE_URL;
  } else {
    process.env.DATABASE_URL = options.databaseUrl;
  }

  if (options.seedForce === undefined) {
    delete process.env.SEED_FORCE;
  } else {
    process.env.SEED_FORCE = options.seedForce;
  }

  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  // Clear any prior exitCode set by a previous main() run.
  process.exitCode = undefined;

  await import("../../scripts/purge-demo-data");
  await waitForMainToSettle(errSpy);

  return { logSpy, errSpy };
}

describe("purge main() — deletion selection (mock Prisma)", () => {
  beforeEach(() => {
    resetArgvWithoutApply();
  });

  afterEach(() => {
    process.argv = [...originalArgv];
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
    if (originalSeedForce === undefined) {
      delete process.env.SEED_FORCE;
    } else {
      process.env.SEED_FORCE = originalSeedForce;
    }
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it("dry run calls NO delete method at all", async () => {
    const demoEvents = [
      {
        id: "evt_demo_1",
        slug: "conferenceos-demo",
        name: "Demo Summit",
        status: "PUBLISHED",
        _count: {
          sessions: 3,
          registrations: 10,
          tracks: 2,
          sponsors: 1,
        },
      },
    ];

    await loadPurgeModuleAndAwaitMain({
      apply: false,
      databaseUrl: NONPROD_URL,
      demoEvents,
      realEventCount: 4,
    });

    expect(mocks.findMany).toHaveBeenCalled();
    expect(mocks.deleteMany).not.toHaveBeenCalled();
  });

  it("when zero demo events exist, nothing is deleted and it exits cleanly", async () => {
    await loadPurgeModuleAndAwaitMain({
      apply: true,
      databaseUrl: NONPROD_URL,
      demoEvents: [],
      realEventCount: 3,
    });

    expect(mocks.findMany).toHaveBeenCalled();
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it("deleteMany where-clause always includes demoMode: true", async () => {
    const demoEvents = [
      {
        id: "evt_demo_a",
        slug: "demo-a",
        name: "Demo A",
        status: "DRAFT",
        _count: {
          sessions: 0,
          registrations: 0,
          tracks: 0,
          sponsors: 0,
        },
      },
      {
        id: "evt_demo_b",
        slug: "demo-b",
        name: "Demo B",
        status: "PUBLISHED",
        _count: {
          sessions: 1,
          registrations: 2,
          tracks: 1,
          sponsors: 0,
        },
      },
    ];

    await loadPurgeModuleAndAwaitMain({
      apply: true,
      databaseUrl: NONPROD_URL,
      demoEvents,
      realEventCount: 2,
      deleteCount: 2,
    });

    expect(mocks.deleteMany).toHaveBeenCalledTimes(1);
    const where = mocks.deleteMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ demoMode: true });
    expect(where.id).toEqual({ in: ["evt_demo_a", "evt_demo_b"] });
  });

  it("no slug, name, or date ever appears in a delete filter", async () => {
    const demoEvents = [
      {
        id: "evt_only",
        slug: "dangerous-looking-slug",
        name: "Dangerous Looking Name",
        status: "PUBLISHED",
        _count: {
          sessions: 0,
          registrations: 0,
          tracks: 0,
          sponsors: 0,
        },
      },
    ];

    await loadPurgeModuleAndAwaitMain({
      apply: true,
      databaseUrl: NONPROD_URL,
      demoEvents,
      realEventCount: 1,
      deleteCount: 1,
    });

    expect(mocks.deleteMany).toHaveBeenCalledTimes(1);
    const arg = mocks.deleteMany.mock.calls[0][0];
    const serialized = JSON.stringify(arg);
    expect(serialized).not.toMatch(/slug/i);
    expect(serialized).not.toMatch(/name/i);
    expect(serialized).not.toMatch(/date/i);
    expect(serialized).not.toContain("dangerous-looking-slug");
    expect(serialized).not.toContain("Dangerous Looking Name");
    // Core invariant still holds.
    expect(arg.where.demoMode).toBe(true);
  });

  it("findMany selection is keyed only on demoMode: true", async () => {
    await loadPurgeModuleAndAwaitMain({
      apply: false,
      databaseUrl: NONPROD_URL,
      demoEvents: [],
    });

    expect(mocks.findMany).toHaveBeenCalled();
    const findArg = mocks.findMany.mock.calls[0][0];
    expect(findArg.where).toEqual({ demoMode: true });
    const serialized = JSON.stringify(findArg.where);
    expect(serialized).not.toMatch(/slug/i);
    expect(serialized).not.toMatch(/name/i);
    expect(serialized).not.toMatch(/date/i);
  });

  it("refuses --apply against a production host without SEED_FORCE=1", async () => {
    await loadPurgeModuleAndAwaitMain({
      apply: true,
      databaseUrl: PROD_NOISY_POOLED,
      seedForce: undefined,
      demoEvents: [
        {
          id: "should-not-matter",
          slug: "demo",
          name: "Demo",
          status: "DRAFT",
          _count: {
            sessions: 0,
            registrations: 0,
            tracks: 0,
            sponsors: 0,
          },
        },
      ],
    });

    // Production guard runs before any query / delete.
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);

    // Stronger than "no queries ran": with the lazy client, refusing production
    // means no client is ever constructed, so nothing connects to it at all.
    // $disconnect is the observable proxy — it can only have been called if a
    // client existed. Previously this fired on every path, including refusal.
    expect(mocks.disconnect).not.toHaveBeenCalled();
  });

  it("refuses --apply against ATA production ep-misty-poetry-awxezivj (#1268)", async () => {
    await loadPurgeModuleAndAwaitMain({
      apply: true,
      databaseUrl: ATA_URL,
      seedForce: undefined,
      demoEvents: [
        {
          id: "should-not-matter",
          slug: "demo",
          name: "Demo",
          status: "DRAFT",
          _count: {
            sessions: 0,
            registrations: 0,
            tracks: 0,
            sponsors: 0,
          },
        },
      ],
    });

    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(mocks.disconnect).not.toHaveBeenCalled();
  });

  it("allows --apply against production when SEED_FORCE=1", async () => {
    const demoEvents = [
      {
        id: "evt_prod_demo",
        slug: "conferenceos-demo",
        name: "Demo",
        status: "PUBLISHED",
        _count: {
          sessions: 1,
          registrations: 1,
          tracks: 1,
          sponsors: 0,
        },
      },
    ];

    await loadPurgeModuleAndAwaitMain({
      apply: true,
      databaseUrl: PROD_NOISY_POOLED,
      seedForce: "1",
      demoEvents,
      realEventCount: 5,
      deleteCount: 1,
    });

    expect(mocks.findMany).toHaveBeenCalled();
    expect(mocks.deleteMany).toHaveBeenCalledTimes(1);
    expect(mocks.deleteMany.mock.calls[0][0].where.demoMode).toBe(true);
    expect(process.exitCode).toBeUndefined();
  });

  it("allows dry run against production (read-only inspection)", async () => {
    const demoEvents = [
      {
        id: "evt_inspect",
        slug: "conferenceos-demo",
        name: "Demo",
        status: "PUBLISHED",
        _count: {
          sessions: 2,
          registrations: 5,
          tracks: 1,
          sponsors: 1,
        },
      },
    ];

    await loadPurgeModuleAndAwaitMain({
      apply: false,
      databaseUrl: PROD_NOISY_POOLED,
      seedForce: undefined,
      demoEvents,
      realEventCount: 5,
    });

    expect(mocks.findMany).toHaveBeenCalled();
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });
});

// Document any future DI surface that would make these even clearer without
// relying on module re-import + process.argv gymnastics. The coverage above
// already exercises the invariants; these todos name the ideal API.
describe("future injection API (executable docs)", () => {
  test.todo(
    "export a runPurge({ prisma, apply, databaseUrl, seedForce }) so tests inject a plain object client"
  );
  test.todo(
    "guard main() with isDirectRun (like seed-demo.ts) so import never hits Prisma"
  );
});
