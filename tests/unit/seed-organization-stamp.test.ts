/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Organization seeder disposable-stamp gate (#293).
 *
 * Drives the exported script entry point with a fake Prisma client.
 * Assertions are the returned exit code and the fake's reads and writes.
 * No live database and no real seed invocation.
 */

import { DEV_ENDPOINT, OTHER_DEV_ENDPOINT } from "../fixtures/operator-identifiers.mjs";

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureSponsorDealPipeline } from "@/lib/crm/ensure-sponsor-pipeline";
import {
  DISPOSABLE_STAMP_HINT,
  disposableStampTarget,
} from "@/lib/disposable-database-stamp";
import {
  isForbiddenProductionHost,
  runSeedOrganization,
  type SeedOrganizationRunOptions,
} from "../../scripts/seed-organization";

vi.mock("dotenv", () => ({
  config: () => ({ parsed: {} }),
}));

vi.mock("@/lib/prisma-factory", () => ({
  createPrismaClient: () => {
    throw new Error("real Prisma client must not be constructed");
  },
}));

vi.mock("@/lib/crm/ensure-sponsor-pipeline", () => ({
  ensureSponsorDealPipeline: vi.fn(async () => ({
    pipelineId: "pipeline",
    createdPipeline: false,
    createdStageKeys: [],
    existingStageKeys: [],
  })),
}));

/** Unlisted dev branch: the strict guard refuses it; a matching stamp can open it. */
const DEV_URL =
  `postgresql://u:p@${DEV_ENDPOINT}-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require`;
const OTHER_DEV_URL =
  `postgresql://u:p@${OTHER_DEV_ENDPOINT}-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require`;
/** Not protected until PROTECTED_DATABASE_HOSTS names it. */
const PROTECTED_URL =
  "postgresql://u:p@db.acme-events.example:5432/conferenceos?sslmode=require";
/** Proven-safe local host. The strict guard allows it without a stamp. */
const LOCAL_URL = "postgresql://postgres@localhost:5433/cos";
const AMBIGUOUS_URL =
  `postgresql://u:p@${DEV_ENDPOINT}.us-east-2.aws.neon.tech/db?host=${OTHER_DEV_ENDPOINT}.us-east-2.aws.neon.tech`;
const HOSTADDR_URL = `${DEV_URL}&hostaddr=203.0.113.42`;
const NULL_TARGET_URL =
  `postgresql://u:p@${DEV_ENDPOINT}-pooler.us-east-2.aws.neon.tech`;

/**
 * Tuple a stamp row would hold for PROTECTED_URL if that host were eligible.
 * The protected-host test plants this on the fake and proves the factory is
 * never asked to read it.
 */
const PROTECTED_LOOKALIKE_TARGET = JSON.stringify([
  "db.acme-events.example",
  5432,
  "conferenceos",
  [],
]);

const PROCEEDING =
  "Proceeding: this database is stamped disposable " +
  "(check with `npm run db:stamp-disposable -- --status`).";

type WriteCall = { where?: { id?: string }; data?: Record<string, unknown> };

type HarnessOptions = {
  stampTarget?: string | null;
  stampThrows?: boolean;
  existing?: { id: string; name: string } | null;
  featured?: { id: string; name: string } | null;
  count?: number;
  omitOrganization?: boolean;
  findFirstError?: unknown;
  updateError?: Error;
};

function makeHarness(options: HarnessOptions = {}) {
  const calls = {
    disconnects: 0,
    stampReads: 0,
    updates: [] as WriteCall[],
    creates: [] as WriteCall[],
    eventReads: 0,
    orgReads: 0,
  };

  const organization = options.omitOrganization
    ? undefined
    : {
        findFirst: async () => {
          calls.orgReads += 1;
          if (options.findFirstError) throw options.findFirstError;
          if (options.existing === undefined) return { id: "org-1", name: "Old Name" };
          return options.existing;
        },
        update: async (args: WriteCall) => {
          calls.updates.push(args);
          if (options.updateError) throw options.updateError;
          return { id: args.where?.id ?? "org-1" };
        },
        create: async (args: WriteCall) => {
          calls.creates.push(args);
          return { id: "created-org" };
        },
        count: async () => options.count ?? 1,
      };

  const client = {
    $disconnect: async () => {
      calls.disconnects += 1;
    },
    event: {
      findUnique: async () => {
        calls.eventReads += 1;
        if (options.featured === undefined) return { id: "evt-1", name: "AI Space Jam" };
        return options.featured;
      },
    },
    organization,
    disposableDatabaseStamp: {
      findUnique: async () => {
        calls.stampReads += 1;
        if (options.stampThrows) throw new Error("stamp table missing");
        if (!options.stampTarget) return null;
        return {
          target: options.stampTarget,
          stampedBy: "test",
          createdAt: new Date(0),
        };
      },
    },
  };

  const factory = vi.fn(() => client);
  return { factory, calls };
}

async function execute(
  harness: ReturnType<typeof makeHarness>,
  input: { url?: string; apply?: boolean; seedForce?: string },
) {
  const logs: string[] = [];
  const errors: string[] = [];
  const env: Record<string, string | undefined> = {};
  if (input.url !== undefined) env.DATABASE_URL = input.url;
  if (input.seedForce !== undefined) env.SEED_FORCE = input.seedForce;
  const code = await runSeedOrganization({
    argv: input.apply ? ["--apply"] : [],
    env,
    createPrisma: harness.factory as unknown as NonNullable<
      SeedOrganizationRunOptions["createPrisma"]
    >,
    log: (message) => logs.push(message),
    error: (message) => errors.push(message),
  });
  return { code, logs: logs.join("\n"), errors: errors.join("\n"), calls: harness.calls, factory: harness.factory };
}

beforeEach(() => {
  vi.stubEnv("PROTECTED_DATABASE_HOSTS", "");
  delete process.env.SEED_FORCE;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("seed-organization disposable stamp (#293)", () => {
  it("pins the ATA runbook to the production override and stamp contract (#539)", () => {
    const runbook = readFileSync("docs/runbooks/ata-upgrade.md", "utf8");
    expect(runbook).toContain(
      `- The seed and purge scripts use shared production-host checks. Those
  checks refuse a production fingerprint unless \`SEED_FORCE\` is exactly
  \`"1"\`. That override is a deliberate, owner-only authorization for a
  destructive production run, never a routine default; scripts using this
  contract proceed without reading a disposable-database stamp. For scripts
  that consult the stamp, a matching stamp can authorize only a non-production
  target refused by the strict guard. It cannot unlock a known production host.`,
    );
    expect(runbook).not.toContain(
      "Remote destructive operations also require a matching disposable-database stamp",
    );
  });

  it("lets --apply update the existing organization when the stamp target matches", async () => {
    expect(isForbiddenProductionHost(DEV_URL, undefined)).toBe(true);
    const target = disposableStampTarget(DEV_URL);
    expect(target).not.toBeNull();
    const result = await execute(makeHarness({ stampTarget: target }), {
      url: DEV_URL,
      apply: true,
    });

    expect(result.errors).not.toContain("REFUSED");
    expect(result.code).toBe(0);
    expect(result.logs).toContain(PROCEEDING);
    expect(result.calls.updates).toHaveLength(1);
    expect(result.calls.updates[0]?.data).toMatchObject({
      name: "AI Space Jam",
      featuredEventId: "evt-1",
      logoUrl: "/brand/space-jam-lockup.svg",
    });
    expect(result.calls.updates[0]?.where).toEqual({ id: "org-1" });
    expect(result.calls.creates).toHaveLength(0);
    expect(result.calls.eventReads).toBe(1);
    expect(result.calls.orgReads).toBe(1);
    expect(result.calls.stampReads).toBe(1);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.disconnects).toBe(1);
    expect(ensureSponsorDealPipeline).not.toHaveBeenCalled();
  });

  it("lets --apply create the organization when the stamp target matches", async () => {
    const target = disposableStampTarget(DEV_URL);
    const result = await execute(
      makeHarness({ stampTarget: target, existing: null, featured: null }),
      { url: DEV_URL, apply: true },
    );

    expect(result.code).toBe(0);
    expect(result.calls.creates).toHaveLength(1);
    expect(result.calls.creates[0]?.data).toMatchObject({
      name: "AI Space Jam",
      featuredEventId: null,
    });
    expect(ensureSponsorDealPipeline).toHaveBeenCalledTimes(1);
    expect(vi.mocked(ensureSponsorDealPipeline).mock.calls[0]?.[1]).toBe("created-org");
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.disconnects).toBe(1);
    expect(result.logs).toContain(PROCEEDING);
  });

  it("refuses a protected host before asking the factory, even with a matching-looking stamp", async () => {
    vi.stubEnv("PROTECTED_DATABASE_HOSTS", "db.acme-events.example");
    expect(isForbiddenProductionHost(PROTECTED_URL, undefined)).toBe(true);
    expect(disposableStampTarget(PROTECTED_URL)).toBeNull();

    const result = await execute(
      makeHarness({ stampTarget: PROTECTED_LOOKALIKE_TARGET }),
      { url: PROTECTED_URL, apply: true },
    );

    expect(result.code).toBe(1);
    expect(result.factory).not.toHaveBeenCalled();
    expect(result.calls.stampReads).toBe(0);
    expect(result.calls.eventReads).toBe(0);
    expect(result.calls.updates).toHaveLength(0);
    expect(result.calls.creates).toHaveLength(0);
    expect(result.calls.disconnects).toBe(0);
    expect(result.errors).toContain("REFUSED");
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.logs).not.toContain(PROCEEDING);
  });

  it.each([
    ["malformed", "not a url"],
    ["whitespace", "   "],
    ["ambiguous", AMBIGUOUS_URL],
    ["hostaddr", HOSTADDR_URL],
    ["null-target", NULL_TARGET_URL],
  ])("refuses a %s --apply target before the factory", async (_label, url) => {
    expect(isForbiddenProductionHost(url, undefined)).toBe(true);
    expect(disposableStampTarget(url)).toBeNull();
    const result = await execute(makeHarness({ stampTarget: PROTECTED_LOOKALIKE_TARGET }), {
      url,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.factory).not.toHaveBeenCalled();
    expect(result.calls.stampReads).toBe(0);
    expect(result.calls.updates).toHaveLength(0);
    expect(result.calls.disconnects).toBe(0);
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
  });

  it("refuses an eligible dev host when the stamp is missing", async () => {
    expect(disposableStampTarget(DEV_URL)).not.toBeNull();
    const result = await execute(makeHarness({ stampTarget: null }), {
      url: DEV_URL,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.calls.updates).toHaveLength(0);
    expect(result.calls.creates).toHaveLength(0);
    expect(result.calls.eventReads).toBe(0);
    expect(result.errors).toContain("REFUSED");
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.logs).not.toContain(PROCEEDING);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.stampReads).toBe(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it("refuses an eligible dev host when the stamp names another target", async () => {
    const copied = disposableStampTarget(OTHER_DEV_URL);
    expect(copied).not.toBeNull();
    expect(copied).not.toBe(disposableStampTarget(DEV_URL));
    const result = await execute(makeHarness({ stampTarget: copied }), {
      url: DEV_URL,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.calls.updates).toHaveLength(0);
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.stampReads).toBe(1);
    expect(result.calls.disconnects).toBe(1);
    expect(result.logs).not.toContain(PROCEEDING);
  });

  it("refuses an eligible dev host when the stamp cannot be read", async () => {
    const result = await execute(makeHarness({ stampThrows: true }), {
      url: DEV_URL,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.calls.updates).toHaveLength(0);
    expect(result.errors).toContain(DISPOSABLE_STAMP_HINT);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.stampReads).toBe(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it("applies with SEED_FORCE=1 and does not consult the stamp", async () => {
    vi.stubEnv("PROTECTED_DATABASE_HOSTS", "db.acme-events.example");
    expect(isForbiddenProductionHost(PROTECTED_URL, "1")).toBe(false);
    const result = await execute(
      makeHarness({ stampTarget: PROTECTED_LOOKALIKE_TARGET }),
      { url: PROTECTED_URL, apply: true, seedForce: "1" },
    );
    expect(result.code).toBe(0);
    expect(result.calls.stampReads).toBe(0);
    expect(result.calls.updates).toHaveLength(1);
    expect(result.calls.updates[0]?.data).toMatchObject({ name: "AI Space Jam" });
    expect(result.logs).not.toContain("stamped disposable");
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it("does not treat SEED_FORCE=true as the override", async () => {
    vi.stubEnv("PROTECTED_DATABASE_HOSTS", "db.acme-events.example");
    expect(isForbiddenProductionHost(PROTECTED_URL, "true")).toBe(true);
    const result = await execute(
      makeHarness({ stampTarget: PROTECTED_LOOKALIKE_TARGET }),
      { url: PROTECTED_URL, apply: true, seedForce: "true" },
    );
    expect(result.code).toBe(1);
    expect(result.factory).not.toHaveBeenCalled();
    expect(result.calls.updates).toHaveLength(0);
    expect(result.errors).toContain("REFUSED");
  });

  it("does not consult the stamp on a dry run", async () => {
    expect(isForbiddenProductionHost(DEV_URL, undefined)).toBe(true);
    const result = await execute(makeHarness({ stampTarget: null }), {
      url: DEV_URL,
      apply: false,
    });
    expect(result.code).toBe(0);
    expect(result.calls.stampReads).toBe(0);
    expect(result.calls.updates).toHaveLength(0);
    expect(result.calls.creates).toHaveLength(0);
    expect(result.calls.eventReads).toBe(1);
    expect(result.calls.orgReads).toBe(1);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.disconnects).toBe(1);
    expect(result.logs).toContain("Dry run — nothing written.");
    expect(result.logs).toContain("Would write:");
    expect(result.logs).not.toContain("stamped disposable");
    expect(result.errors).not.toContain(DISPOSABLE_STAMP_HINT);
  });

  it("applies to a host the strict guard already allows without reading a stamp", async () => {
    expect(isForbiddenProductionHost(LOCAL_URL, undefined)).toBe(false);
    const result = await execute(makeHarness({ stampTarget: null }), {
      url: LOCAL_URL,
      apply: true,
    });
    expect(result.code).toBe(0);
    expect(result.calls.stampReads).toBe(0);
    expect(result.calls.updates).toHaveLength(1);
    expect(result.calls.updates[0]?.data).toMatchObject({
      name: "AI Space Jam",
      featuredEventId: "evt-1",
    });
    expect(result.logs).not.toContain("stamped disposable");
    expect(result.calls.disconnects).toBe(1);
  });

  it("refuses a missing DATABASE_URL before constructing a client", async () => {
    const result = await execute(makeHarness(), { apply: true });
    expect(result.code).toBe(1);
    expect(result.factory).not.toHaveBeenCalled();
    expect(result.errors).toContain("DATABASE_URL is not set");
    expect(result.calls.disconnects).toBe(0);
  });

  it("still tells the operator to regenerate Prisma when the delegate is missing", async () => {
    const result = await execute(makeHarness({ omitOrganization: true }), {
      url: LOCAL_URL,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.errors).toContain("npx prisma generate");
    expect(result.calls.updates).toHaveLength(0);
    expect(result.calls.eventReads).toBe(0);
    expect(result.factory).toHaveBeenCalledTimes(1);
    expect(result.calls.disconnects).toBe(1);
  });

  it("still reports a missing Organization table", async () => {
    const result = await execute(makeHarness({ findFirstError: { code: "P2021" } }), {
      url: LOCAL_URL,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.errors).toContain("npx prisma migrate deploy");
    expect(result.calls.updates).toHaveLength(0);
    expect(result.calls.disconnects).toBe(1);
  });

  it("still warns when the write does not leave a singleton", async () => {
    const result = await execute(makeHarness({ count: 2 }), {
      url: LOCAL_URL,
      apply: true,
    });
    expect(result.code).toBe(1);
    expect(result.calls.updates).toHaveLength(1);
    expect(result.errors).toContain("WARNING");
    expect(result.errors).toContain("2 organization rows");
    expect(result.calls.disconnects).toBe(1);
  });

  it("disconnects the client when the organization write fails", async () => {
    const target = disposableStampTarget(DEV_URL);
    const harness = makeHarness({
      stampTarget: target,
      updateError: new Error("update failed"),
    });
    await expect(execute(harness, { url: DEV_URL, apply: true })).rejects.toThrow(
      "update failed",
    );
    expect(harness.calls.updates).toHaveLength(1);
    expect(harness.calls.disconnects).toBe(1);
    expect(harness.factory).toHaveBeenCalledTimes(1);
  });

  it("disconnects and rethrows an unexpected organization read", async () => {
    const harness = makeHarness({ findFirstError: new Error("connection reset") });
    await expect(execute(harness, { url: LOCAL_URL, apply: true })).rejects.toThrow(
      "connection reset",
    );
    expect(harness.calls.disconnects).toBe(1);
    expect(harness.calls.updates).toHaveLength(0);
    expect(harness.factory).toHaveBeenCalledTimes(1);
  });
});
