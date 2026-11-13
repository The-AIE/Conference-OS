/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Unit tests for scripts/purge-seeded-events.ts (#1454).
 *
 * In-memory mock Prisma — NEVER connects to a real database. Cascade
 * descendants on the happy-path fixture are inside SEEDED_ROW_MODELS (or
 * absent). This is not proof that real seeder output purges cleanly:
 * current seeders write Track / EventPolicy / EventSponsor / SponsorTier
 * rows that have no seedBatch and therefore block by rule 2.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { disposableStampTarget } from "@/lib/disposable-database-stamp";

vi.mock("@/lib/prisma-factory", () => ({
  createPrismaClient: vi.fn(() => {
    throw new Error(
      "purge-seeded-events tests must inject a client; do not open Prisma"
    );
  }),
}));

import {
  applySeededEventPurge,
  assertCascadeMethodsAgree,
  buildEventScopedWhere,
  cascadeMethodDisagreement,
  findCandidateEvents,
  inventoryEventDescendants,
  isForbiddenProductionHost,
  liveEventCascadeClosure,
  main,
  parsePurgeArgs,
  scanEventCascadeClosure,
  walkEventCascadeClosure,
  type CascadeClosure,
  type PurgeClient,
  type SeededEventCandidate,
} from "../../scripts/purge-seeded-events";

const LIVE_SCHEMA = readFileSync(
  path.join(process.cwd(), "prisma", "schema.prisma"),
  "utf8"
);

const MINI_SCHEMA = `
model Event {
  id       String    @id
  sessions Session[]
}
model Session {
  id      String          @id
  eventId String
  event   Event           @relation(fields: [eventId], references: [id], onDelete: Cascade)
  reviews SessionReview[]
}
model SessionReview {
  id        String  @id
  sessionId String
  session   Session @relation(fields: [sessionId], references: [id], onDelete: Cascade)
}
model Orphan {
  id      String @id
  otherId String
  other   Other  @relation(fields: [otherId], references: [id], onDelete: Cascade)
}
model Other {
  id      String   @id
  orphans Orphan[]
}
`;

const BATCH_A = "seed-fixture:20260826T000000Z:aaaaaaaa";
const BATCH_B = "seed-fixture:20260826T000000Z:bbbbbbbb";

const PROD_URL =
  "postgresql://user:pass@ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require";
const NONPROD_URL =
  "postgresql://user:pass@ep-little-sound-avxpucoh-pooler.c-11.us-east-1.aws.neon.tech/neondb?sslmode=require";
// #45: an operator's own dev branch, on no list; only a stamp opens it.
const UNLISTED_DEV_URL =
  "postgresql://user:pass@ep-quiet-river-a1b2c3d4-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require";

/** Wrap a mock client so it carries a DisposableDatabaseStamp row. */
function withStamp(client: PurgeClient, target: string | null): PurgeClient {
  return new Proxy(client, {
    get(t, prop) {
      if (prop === "disposableDatabaseStamp") {
        return { findUnique: async () => (target === null ? null : { target }) };
      }
      return Reflect.get(t, prop);
    },
  });
}

type Row = Record<string, unknown>;
type Store = Record<string, Row[]>;

function matchesWhere(row: Row, where: unknown): boolean {
  if (where == null || typeof where !== "object") return true;
  const w = where as Record<string, unknown>;
  for (const [key, expected] of Object.entries(w)) {
    if (expected !== null && typeof expected === "object" && !Array.isArray(expected)) {
      const exp = expected as Record<string, unknown>;
      if ("not" in exp && Object.keys(exp).length === 1) {
        if (exp.not === null) {
          if (row[key] == null) return false;
          continue;
        }
      }
      if ("in" in exp) {
        if (!(exp.in as unknown[]).includes(row[key])) return false;
        continue;
      }
      const nested = row[key];
      if (nested == null || typeof nested !== "object") return false;
      if (!matchesWhere(nested as Row, expected)) return false;
      continue;
    }
    if (row[key] !== expected) return false;
  }
  return true;
}

function rowBelongsToEvent(row: Row, eventId: string): boolean {
  const seen = new Set<unknown>();
  function walk(value: unknown): boolean {
    if (value == null || typeof value !== "object") return false;
    if (seen.has(value)) return false;
    seen.add(value);
    const rec = value as Row;
    if (rec.eventId === eventId) return true;
    if (rec.id === eventId) return true;
    return Object.values(rec).some(walk);
  }
  return walk(row);
}

function createMockDb(
  initial: Store,
  options: { throwAfterDelete?: boolean } = {}
): { client: PurgeClient; store: Store; locks: unknown[][]; deleteManyCalls: unknown[] } {
  const store: Store = structuredClone(initial);
  const locks: unknown[][] = [];
  const deleteManyCalls: unknown[] = [];

  const makeClient = (active: Store): PurgeClient => {
    const eventDelegate = {
      findUnique: async (args: unknown) => {
        const where = (args as { where?: Row }).where ?? {};
        return (
          (active.event ?? []).find((row) => matchesWhere(row, where)) as
            | (Row & {
                id: string;
                slug: string;
                name: string;
                seedBatch: string | null;
              })
            | undefined
        ) ?? null;
      },
      findMany: async (args: unknown) => {
        const where = (args as { where?: Row }).where ?? {};
        return (active.event ?? []).filter((row) => matchesWhere(row, where)) as Array<{
          id: string;
          slug: string;
          name: string;
          seedBatch: string | null;
        }>;
      },
      deleteMany: async (args: unknown) => {
        deleteManyCalls.push(args);
        const where = (args as { where?: Row }).where ?? {};
        const before = active.event ?? [];
        const toDelete = before.filter((row) => matchesWhere(row, where));
        const ids = new Set(toDelete.map((row) => String(row.id)));
        for (const key of Object.keys(active)) {
          active[key] = (active[key] ?? []).filter((row) => {
            if (key === "event") return !ids.has(String(row.id));
            return ![...ids].some((id) => rowBelongsToEvent(row, id));
          });
        }
        if (options.throwAfterDelete) {
          throw new Error("injected failure after deleteMany");
        }
        return { count: toDelete.length };
      },
    };

    const handler: ProxyHandler<PurgeClient> = {
      get(target, prop) {
        if (prop in target) return target[prop as keyof PurgeClient];
        if (typeof prop !== "string" || prop.startsWith("$")) return undefined;
        const table = prop;
        return {
          findMany: async (args: unknown) => {
            const where = (args as { where?: Row }).where ?? {};
            return (active[table] ?? []).filter((row) => matchesWhere(row, where));
          },
          count: async (args: unknown) => {
            const where = (args as { where?: Row }).where ?? {};
            return (active[table] ?? []).filter((row) => matchesWhere(row, where))
              .length;
          },
        };
      },
    };

    const base = {
      event: eventDelegate,
      $transaction: async <T>(fn: (tx: PurgeClient) => Promise<T>): Promise<T> => {
        const snapshot = structuredClone(active);
        try {
          return await fn(makeClient(active));
        } catch (err) {
          for (const key of Object.keys(active)) delete active[key];
          Object.assign(active, snapshot);
          throw err;
        }
      },
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        locks.push([strings.join("?"), ...values]);
        const eventId = values[0];
        const found = (active.event ?? []).some((row) => row.id === eventId);
        return found ? [{ id: eventId }] : [];
      },
    } as PurgeClient;

    return new Proxy(base, handler);
  };

  return { client: makeClient(store), store, locks, deleteManyCalls };
}

function candidate(
  partial: Partial<SeededEventCandidate> & Pick<SeededEventCandidate, "id" | "slug">
): SeededEventCandidate {
  return {
    name: partial.name ?? partial.slug,
    seedBatch: partial.seedBatch ?? BATCH_A,
    ...partial,
  };
}

const originalExitCode = process.exitCode;

afterEach(() => {
  process.exitCode = originalExitCode;
});

// ─── 7. Completeness cross-check ────────────────────────────────

describe("cascade completeness cross-check", () => {
  it("two independent methods agree on a non-trivial synthetic sub-schema", () => {
    const walker = walkEventCascadeClosure(MINI_SCHEMA);
    const scan = scanEventCascadeClosure(MINI_SCHEMA);
    expect(new Set(walker.models)).toEqual(new Set(["Session", "SessionReview"]));
    expect(new Set(scan.models)).toEqual(new Set(walker.models));
    expect(() =>
      assertCascadeMethodsAgree(new Set(walker.models), new Set(scan.models))
    ).not.toThrow();
    expect(walker.models).not.toContain("Orphan");
    expect(walker.models).not.toContain("Other");
    expect(walker.models).not.toContain("Event");
  });

  it("cross-check fails red when one method omits a model (disagreement is load-bearing)", () => {
    const walker = new Set(walkEventCascadeClosure(MINI_SCHEMA).models);
    const stubbedScan = new Set(
      [...scanEventCascadeClosure(MINI_SCHEMA).models].filter(
        (m) => m !== "SessionReview"
      )
    );
    const disagreement = cascadeMethodDisagreement(walker, stubbedScan);
    expect(disagreement.onlyWalker).toEqual(["SessionReview"]);
    expect(disagreement.onlyScan).toEqual([]);
    expect(() => assertCascadeMethodsAgree(walker, stubbedScan)).toThrow(
      /Cascade completeness cross-check failed[\s\S]*only in walker: SessionReview/
    );
  });

  it("live schema: walker and regex scan agree, SessionReview is ≥2-hop, Sponsor is not inventoried", () => {
    const walker = walkEventCascadeClosure(LIVE_SCHEMA);
    const scan = scanEventCascadeClosure(LIVE_SCHEMA);
    expect(new Set(walker.models)).toEqual(new Set(scan.models));
    expect(() => liveEventCascadeClosure(LIVE_SCHEMA)).not.toThrow();

    expect(walker.models).toContain("SessionReview");
    expect(walker.models).toContain("EventSponsor");
    expect(walker.models).toContain("Track");
    expect(walker.models).toContain("EventPolicy");
    expect(walker.models).toContain("SponsorTier");
    expect(walker.models).not.toContain("Sponsor");
    expect(walker.models).not.toContain("Event");

    const reviewPath = walker.paths.SessionReview;
    expect(reviewPath).toBeDefined();
    expect(reviewPath.length).toBeGreaterThanOrEqual(2);
    expect(reviewPath[0]?.childModel).toBe("SessionReview");
    expect(reviewPath[0]?.fromFields).not.toContain("eventId");
    expect(reviewPath.some((hop) => hop.fromFields.includes("eventId"))).toBe(
      true
    );
  });

  it("Event-scoped where is nested for ≥2-hop SessionReview and direct for Session", () => {
    const closure = walkEventCascadeClosure(LIVE_SCHEMA);
    expect(buildEventScopedWhere(closure.paths.Session, "evt_a")).toEqual({
      eventId: "evt_a",
    });
    expect(buildEventScopedWhere(closure.paths.SessionReview, "evt_a")).toEqual({
      session: { eventId: "evt_a" },
    });
    expect(
      buildEventScopedWhere(closure.paths.VirtualRegistration, "evt_a")
    ).toEqual({
      virtualSession: { session: { eventId: "evt_a" } },
    });
  });
});

describe("parsePurgeArgs", () => {
  it("is dry-run unless --apply is present", () => {
    expect(parsePurgeArgs([]).apply).toBe(false);
    expect(parsePurgeArgs(["--event", "x"]).apply).toBe(false);
    expect(parsePurgeArgs(["--apply"]).apply).toBe(true);
  });

  it("reads --event and --batch", () => {
    expect(parsePurgeArgs(["--event", "alpha", "--batch", "b1"])).toMatchObject({
      eventSlug: "alpha",
      batchId: "b1",
    });
  });
});

// ─── 1 / 2 / 3 / 4 / 8 inventory + apply ────────────────────────

describe("inventory and apply (synthetic fixture, not seeder output)", () => {
  const live: CascadeClosure = liveEventCascadeClosure(LIVE_SCHEMA);

  it("synthetic event whose only cascade descendants are inside SEEDED_ROW_MODELS and non-null — purge succeeds, descendants gone", async () => {
    const { client, store } = createMockDb({
      event: [
        {
          id: "evt_clean",
          slug: "synthetic-clean",
          name: "Synthetic Clean",
          seedBatch: BATCH_A,
        },
      ],
      session: [
        {
          id: "ses_1",
          eventId: "evt_clean",
          title: "Talk",
          seedBatch: BATCH_A,
        },
      ],
      sessionSpeaker: [
        {
          id: "spk_1",
          sessionId: "ses_1",
          name: "Ada",
          seedBatch: BATCH_A,
          session: { eventId: "evt_clean" },
        },
      ],
      ticketType: [
        {
          id: "tt_1",
          eventId: "evt_clean",
          name: "GA",
          seedBatch: BATCH_A,
        },
      ],
      faqItem: [
        {
          id: "faq_1",
          eventId: "evt_clean",
          question: "Where?",
          seedBatch: BATCH_A,
        },
      ],
    });

    const event = candidate({
      id: "evt_clean",
      slug: "synthetic-clean",
      name: "Synthetic Clean",
    });
    const blocks = await inventoryEventDescendants(client, event.id, live);
    expect(blocks).toEqual([]);

    const result = await applySeededEventPurge(client, event, live);
    expect(result.deleted).toBe(true);
    expect(result.count).toBe(1);
    expect(store.event).toHaveLength(0);
    expect(store.session).toHaveLength(0);
    expect(store.sessionSpeaker).toHaveLength(0);
    expect(store.ticketType).toHaveLength(0);
    expect(store.faqItem).toHaveLength(0);
  });

  it("SEEDED_ROW_MODELS descendant with seedBatch: null is refused and nothing is deleted", async () => {
    const { client, store, deleteManyCalls } = createMockDb({
      event: [
        {
          id: "evt_null",
          slug: "synthetic-null-session",
          name: "Null Session",
          seedBatch: BATCH_A,
        },
      ],
      session: [
        {
          id: "ses_null",
          eventId: "evt_null",
          title: "Unmarked talk",
          seedBatch: null,
        },
      ],
    });

    const event = candidate({
      id: "evt_null",
      slug: "synthetic-null-session",
    });
    const blocks = await inventoryEventDescendants(client, event.id, live);
    expect(blocks.some((b) => b.model === "Session")).toBe(true);
    expect(blocks.find((b) => b.model === "Session")?.reason).toMatch(
      /unmarked/
    );

    const result = await applySeededEventPurge(client, event, live);
    expect(result.deleted).toBe(false);
    expect(deleteManyCalls).toHaveLength(0);
    expect(store.event).toHaveLength(1);
    expect(store.session).toHaveLength(1);
    expect(store.session[0]?.id).toBe("ses_null");
  });

  it("≥2-hop SessionReview (no eventId, no seedBatch) refuses the purge — walker does not stop at 1-hop children", async () => {
    const { client, store, deleteManyCalls } = createMockDb({
      event: [
        {
          id: "evt_deep",
          slug: "synthetic-deep",
          name: "Deep",
          seedBatch: BATCH_A,
        },
      ],
      session: [
        {
          id: "ses_deep",
          eventId: "evt_deep",
          title: "Workshop",
          seedBatch: BATCH_A,
        },
      ],
      sessionReview: [
        {
          id: "rev_1",
          sessionId: "ses_deep",
          rating: 5,
          session: { eventId: "evt_deep" },
        },
      ],
    });

    const event = candidate({ id: "evt_deep", slug: "synthetic-deep" });
    const blocks = await inventoryEventDescendants(client, event.id, live);
    expect(blocks.map((b) => b.model)).toContain("SessionReview");
    expect(blocks.find((b) => b.model === "SessionReview")?.reason).toMatch(
      /no seedBatch/
    );

    const result = await applySeededEventPurge(client, event, live);
    expect(result.deleted).toBe(false);
    expect(deleteManyCalls).toHaveLength(0);
    expect(store.event).toHaveLength(1);
    expect(store.sessionReview).toHaveLength(1);
  });

  it("two-event scoping: Event A clean, Event B has a blocking descendant; purging A succeeds and B is untouched", async () => {
    const { client, store } = createMockDb({
      event: [
        {
          id: "evt_a",
          slug: "event-a",
          name: "A",
          seedBatch: BATCH_A,
        },
        {
          id: "evt_b",
          slug: "event-b",
          name: "B",
          seedBatch: BATCH_A,
        },
      ],
      session: [
        {
          id: "ses_a",
          eventId: "evt_a",
          title: "A talk",
          seedBatch: BATCH_A,
        },
        {
          id: "ses_b",
          eventId: "evt_b",
          title: "B talk",
          seedBatch: BATCH_A,
        },
      ],
      sessionReview: [
        {
          id: "rev_b",
          sessionId: "ses_b",
          rating: 1,
          session: { eventId: "evt_b" },
        },
      ],
    });

    const a = candidate({ id: "evt_a", slug: "event-a", name: "A" });
    const aBlocks = await inventoryEventDescendants(client, a.id, live);
    expect(aBlocks).toEqual([]);

    const result = await applySeededEventPurge(client, a, live);
    expect(result.deleted).toBe(true);
    expect(store.event.map((e) => e.id)).toEqual(["evt_b"]);
    expect(store.session.map((s) => s.id)).toEqual(["ses_b"]);
    expect(store.sessionReview).toHaveLength(1);
    expect(store.sessionReview[0]?.id).toBe("rev_b");
  });

  it("cross-batch descendant with non-null seedBatch is allowed; null still blocks", async () => {
    const allowed = createMockDb({
      event: [
        {
          id: "evt_cross",
          slug: "cross-batch",
          name: "Cross",
          seedBatch: BATCH_A,
        },
      ],
      session: [
        {
          id: "ses_other_batch",
          eventId: "evt_cross",
          title: "Other batch",
          seedBatch: BATCH_B,
        },
      ],
    });
    const allowedBlocks = await inventoryEventDescendants(
      allowed.client,
      "evt_cross",
      live
    );
    expect(allowedBlocks).toEqual([]);

    const blocked = createMockDb({
      event: [
        {
          id: "evt_cross_null",
          slug: "cross-null",
          name: "Cross null",
          seedBatch: BATCH_A,
        },
      ],
      session: [
        {
          id: "ses_null_batch",
          eventId: "evt_cross_null",
          title: "Null",
          seedBatch: null,
        },
      ],
    });
    const blockedBlocks = await inventoryEventDescendants(
      blocked.client,
      "evt_cross_null",
      live
    );
    expect(blockedBlocks.some((b) => b.model === "Session")).toBe(true);
  });

  it("transaction atomicity: failure partway through the delete set leaves zero rows deleted for that event", async () => {
    const { client, store } = createMockDb(
      {
        event: [
          {
            id: "evt_atomic",
            slug: "atomic",
            name: "Atomic",
            seedBatch: BATCH_A,
          },
        ],
        session: [
          {
            id: "ses_atomic",
            eventId: "evt_atomic",
            title: "Talk",
            seedBatch: BATCH_A,
          },
        ],
      },
      { throwAfterDelete: true }
    );

    const event = candidate({ id: "evt_atomic", slug: "atomic" });
    await expect(applySeededEventPurge(client, event, live)).rejects.toThrow(
      /injected failure after deleteMany/
    );
    expect(store.event).toHaveLength(1);
    expect(store.event[0]?.id).toBe("evt_atomic");
    expect(store.session).toHaveLength(1);
    expect(store.session[0]?.id).toBe("ses_atomic");
  });

  it("deleteMany re-asserts seedBatch: { not: null } rather than deleting by id alone", async () => {
    const { client, deleteManyCalls } = createMockDb({
      event: [
        {
          id: "evt_where",
          slug: "where-check",
          name: "Where",
          seedBatch: BATCH_A,
        },
      ],
    });
    await applySeededEventPurge(
      client,
      candidate({ id: "evt_where", slug: "where-check" }),
      live
    );
    expect(deleteManyCalls).toHaveLength(1);
    const arg = deleteManyCalls[0] as { where: Row };
    expect(arg.where).toMatchObject({
      id: "evt_where",
      seedBatch: { not: null },
    });
    expect(JSON.stringify(arg.where)).not.toMatch(/slug/i);
  });

  it("--batch filters Events only; it does not change descendant scoping", async () => {
    const { client } = createMockDb({
      event: [
        {
          id: "evt_batch_a",
          slug: "batch-a",
          name: "A",
          seedBatch: BATCH_A,
        },
        {
          id: "evt_batch_b",
          slug: "batch-b",
          name: "B",
          seedBatch: BATCH_B,
        },
      ],
    });
    const found = await findCandidateEvents(client, { batchId: BATCH_A });
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.events.map((e) => e.slug)).toEqual(["batch-a"]);
  });
});

// ─── 5 / 6 CLI ──────────────────────────────────────────────────

describe("CLI main() — named event, production guard, partitioned dry run", () => {
  it("6. --event naming a missing slug exits non-zero and deletes nothing", async () => {
    const { client, deleteManyCalls } = createMockDb({ event: [] });
    const logs: string[] = [];
    const errors: string[] = [];
    const code = await main({
      db: client,
      argv: ["--event", "does-not-exist"],
      env: { DATABASE_URL: NONPROD_URL },
      schemaText: LIVE_SCHEMA,
      log: (l) => logs.push(l),
      error: (l) => errors.push(l),
    });
    expect(code).toBe(1);
    expect(errors.join("\n")).toMatch(/Event not found: does-not-exist/);
    expect(deleteManyCalls).toHaveLength(0);
  });

  it("6. --event naming an event whose own seedBatch is null exits non-zero and deletes nothing", async () => {
    const { client, deleteManyCalls, store } = createMockDb({
      event: [
        {
          id: "evt_unmarked",
          slug: "unmarked-event",
          name: "Unmarked",
          seedBatch: null,
        },
      ],
    });
    const errors: string[] = [];
    const code = await main({
      db: client,
      argv: ["--event", "unmarked-event", "--apply"],
      env: { DATABASE_URL: NONPROD_URL },
      schemaText: LIVE_SCHEMA,
      log: () => {},
      error: (l) => errors.push(l),
    });
    expect(code).toBe(1);
    expect(errors.join("\n")).toMatch(/null seedBatch/);
    expect(deleteManyCalls).toHaveLength(0);
    expect(store.event).toHaveLength(1);
  });

  it("5. --apply CLI path refuses a production host without SEED_FORCE=1 even for a fully-clean event", async () => {
    const { client, deleteManyCalls, locks } = createMockDb({
      event: [
        {
          id: "evt_prod",
          slug: "clean-prod",
          name: "Clean",
          seedBatch: BATCH_A,
        },
      ],
    });
    const errors: string[] = [];
    const code = await main({
      db: client,
      argv: ["--apply", "--event", "clean-prod"],
      env: { DATABASE_URL: PROD_URL },
      schemaText: LIVE_SCHEMA,
      log: () => {},
      error: (l) => errors.push(l),
    });
    expect(code).toBe(1);
    expect(errors.join("\n")).toMatch(/REFUSED: --apply against a production host/);
    expect(deleteManyCalls).toHaveLength(0);
    expect(locks).toHaveLength(0);
  });

  it("5. --apply CLI path proceeds against production with SEED_FORCE=1", async () => {
    const { client, deleteManyCalls, store } = createMockDb({
      event: [
        {
          id: "evt_prod_force",
          slug: "clean-prod-force",
          name: "Clean",
          seedBatch: BATCH_A,
        },
      ],
    });
    const code = await main({
      db: client,
      argv: ["--apply", "--event", "clean-prod-force"],
      env: { DATABASE_URL: PROD_URL, SEED_FORCE: "1" },
      schemaText: LIVE_SCHEMA,
      log: () => {},
      error: () => {},
    });
    expect(code).toBe(0);
    expect(deleteManyCalls).toHaveLength(1);
    expect(store.event).toHaveLength(0);
  });

  it("#45 --apply refuses an unlisted dev host that has no disposable stamp", async () => {
    const { client, deleteManyCalls, store } = createMockDb({
      event: [{ id: "evt_dev", slug: "clean-dev", name: "Clean", seedBatch: BATCH_A }],
    });
    const errors: string[] = [];
    const code = await main({
      db: client,
      argv: ["--apply", "--event", "clean-dev"],
      env: { DATABASE_URL: UNLISTED_DEV_URL },
      schemaText: LIVE_SCHEMA,
      log: () => {},
      error: (l) => errors.push(l),
    });
    expect(code).toBe(1);
    expect(errors.join("\n")).toMatch(/db:stamp-disposable/);
    expect(deleteManyCalls).toHaveLength(0);
    expect(store.event).toHaveLength(1);
  });

  it("#45 --apply purges an unlisted dev host stamped disposable through the same target", async () => {
    const { client, deleteManyCalls, store } = createMockDb({
      event: [{ id: "evt_dev2", slug: "clean-dev-2", name: "Clean", seedBatch: BATCH_A }],
    });
    const code = await main({
      db: withStamp(client, disposableStampTarget(UNLISTED_DEV_URL)),
      argv: ["--apply", "--event", "clean-dev-2"],
      env: { DATABASE_URL: UNLISTED_DEV_URL },
      schemaText: LIVE_SCHEMA,
      log: () => {},
      error: () => {},
    });
    expect(code).toBe(0);
    expect(deleteManyCalls).toHaveLength(1);
    expect(store.event).toHaveLength(0);
  });

  it("#45 --apply still refuses production when a stamp row is present", async () => {
    const { client, deleteManyCalls, store } = createMockDb({
      event: [{ id: "evt_prod2", slug: "clean-prod-2", name: "Clean", seedBatch: BATCH_A }],
    });
    const code = await main({
      db: withStamp(
        client,
        // the target PROD_URL would have if production were not excluded
        JSON.stringify(["ep-noisy-wildflower-amb4t05z-pooler.us-east-1.aws.neon.tech", 5432, "neondb", []])
      ),
      argv: ["--apply", "--event", "clean-prod-2"],
      env: { DATABASE_URL: PROD_URL },
      schemaText: LIVE_SCHEMA,
      log: () => {},
      error: () => {},
    });
    expect(code).toBe(1);
    expect(deleteManyCalls).toHaveLength(0);
    expect(store.event).toHaveLength(1);
  });

  it("dry run prints the full partitioned set (purgeable AND blocked) and deletes nothing", async () => {
    const { client, deleteManyCalls } = createMockDb({
      event: [
        {
          id: "evt_ok",
          slug: "ok-event",
          name: "OK",
          seedBatch: BATCH_A,
        },
        {
          id: "evt_bad",
          slug: "bad-event",
          name: "Bad",
          seedBatch: BATCH_A,
        },
      ],
      session: [
        {
          id: "ses_ok",
          eventId: "evt_ok",
          title: "OK talk",
          seedBatch: BATCH_A,
        },
        {
          id: "ses_bad",
          eventId: "evt_bad",
          title: "Bad talk",
          seedBatch: BATCH_A,
        },
      ],
      sessionReview: [
        {
          id: "rev_bad",
          sessionId: "ses_bad",
          rating: 2,
          session: { eventId: "evt_bad" },
        },
      ],
    });
    const logs: string[] = [];
    const code = await main({
      db: client,
      argv: [],
      env: { DATABASE_URL: NONPROD_URL },
      schemaText: LIVE_SCHEMA,
      log: (l) => logs.push(l),
      error: () => {},
    });
    expect(code).toBe(0);
    expect(deleteManyCalls).toHaveLength(0);
    const text = logs.join("\n");
    expect(text).toMatch(/mode\s+: dry run/);
    expect(text).toMatch(/Would purge \(1\):/);
    expect(text).toMatch(/ok-event/);
    expect(text).toMatch(/Blocked \(1\):/);
    expect(text).toMatch(/bad-event/);
    expect(text).toMatch(/SessionReview/);
    expect(text).toMatch(/Dry run — nothing was deleted/);
  });

  it("apply purges a clean event independently of a blocked event in the same run", async () => {
    const { client, store } = createMockDb({
      event: [
        {
          id: "evt_ok",
          slug: "ok-event",
          name: "OK",
          seedBatch: BATCH_A,
        },
        {
          id: "evt_bad",
          slug: "bad-event",
          name: "Bad",
          seedBatch: BATCH_A,
        },
      ],
      sessionReview: [
        {
          id: "rev_bad",
          sessionId: "ses_missing",
          rating: 2,
          session: { eventId: "evt_bad" },
        },
      ],
    });
    const code = await main({
      db: client,
      argv: ["--apply"],
      env: { DATABASE_URL: NONPROD_URL },
      schemaText: LIVE_SCHEMA,
      log: () => {},
      error: () => {},
    });
    expect(code).toBe(1);
    expect(store.event.map((e) => e.slug)).toEqual(["bad-event"]);
    expect(store.sessionReview).toHaveLength(1);
  });

  it("isForbiddenProductionHost is wired to the shared host guard (SEED_FORCE exact '1')", () => {
    expect(isForbiddenProductionHost(PROD_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(PROD_URL, "1")).toBe(false);
    expect(isForbiddenProductionHost(PROD_URL, "true")).toBe(true);
    expect(isForbiddenProductionHost(NONPROD_URL, undefined)).toBe(false);
  });
});
