/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1364 — list-seeded / purge-seeded safety.
 *
 * Mirrors scripts/purge-demo-data.ts: dry-run by default, prod-host
 * refusal, delete only by seedBatch, abort on empty apply, print host
 * (host printing is CLI; the apply path is tested here).
 *
 * NEVER connects to a real database.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  describeSeedBatch,
  isApplyRequested,
  seedBatchEqualsWhere,
  seedBatchListWhere,
  UNMARKED_PROVENANCE,
} from "../../scripts/seed-batch";
import {
  formatPurgeReport,
  isForbiddenProductionHost,
  parsePurgeSeededArgs,
  purgeSeededWhere,
  runPurgeSeeded,
  validatePurgeSeededArgs,
  type PurgeSeededDb,
} from "../../scripts/purge-seeded";
import {
  collectSeededRows,
  collectUnmarkedCounts,
  parseListSeededArgs,
} from "../../scripts/list-seeded";

const MARKER_NOISY = "ep-noisy-wildflower-amb4t05z";
const MARKER_ATA = "ep-misty-poetry-awxezivj";
const PROD_NOISY_POOLED = `postgresql://user:pass@${MARKER_NOISY}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const ATA_URL = `postgresql://user:pass@${MARKER_ATA}-pooler.c-12.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const NONPROD_URL =
  "postgresql://user:pass@ep-little-sound-avxpucoh-pooler.c-11.us-east-1.aws.neon.tech/neondb?sslmode=require";

const BATCH = "seed-demo:20260819T170532Z:a3f9c1d2";

/**
 * True when a Prisma where-clause would also select seedBatch IS NULL.
 * The safety `NOT: { seedBatch: null }` is the opposite and must not trip this.
 */
function whereMatchesNullSeedBatch(where: unknown): boolean {
  if (where === null || typeof where !== "object") return false;
  const record = where as Record<string, unknown>;
  if (record.seedBatch === null) return true;
  if (
    record.seedBatch &&
    typeof record.seedBatch === "object" &&
    (record.seedBatch as { equals?: unknown }).equals === null
  ) {
    return true;
  }
  if (Array.isArray(record.OR)) {
    return record.OR.some((clause) => whereMatchesNullSeedBatch(clause));
  }
  return false;
}

function mockPurgeDb(options?: {
  event?: { id: string; slug: string } | null;
  rows?: {
    events?: Array<{ id: string; slug: string; name: string; seedBatch: string | null }>;
    sessions?: Array<{
      id: string;
      title: string;
      seedBatch: string | null;
      event: { slug: string };
    }>;
    speakers?: Array<{
      id: string;
      name: string;
      seedBatch: string | null;
      session: { event: { slug: string } };
    }>;
    tickets?: Array<{
      id: string;
      name: string;
      seedBatch: string | null;
      event: { slug: string };
    }>;
    sponsors?: Array<{
      id: string;
      companyName: string;
      seedBatch: string | null;
      events: Array<{ event: { slug: string } }>;
    }>;
    faqs?: Array<{
      id: string;
      question: string;
      seedBatch: string | null;
      event: { slug: string };
    }>;
  };
  inventory?: {
    registrations?: Array<{ id: string; eventId?: string; ticketTypeId?: string }>;
    eventPolicies?: Array<{ id: string; eventId?: string; title?: string }>;
    ticketOrders?: Array<{ id: string; eventId?: string; ticketTypeId?: string }>;
    sessionSignups?: Array<{ id: string; sessionId?: string; eventId?: string }>;
    sessionAttendanceEvidence?: Array<{
      id: string;
      sessionId?: string;
      eventId?: string;
    }>;
    eventSponsors?: Array<{
      id: string;
      eventId: string;
      sponsorId: string;
      event: { slug: string };
    }>;
    offsiteEvents?: Array<{ id: string; sponsorId: string | null; title?: string }>;
  };
}) {
  const event = options?.event === undefined
    ? { id: "evt_1", slug: "all-things-ai-2027" }
    : options.event;
  const rows = options?.rows ?? {};
  const inventory = options?.inventory ?? {};
  const db = {
    $transaction: vi.fn(),
    event: {
      findUnique: vi.fn().mockResolvedValue(event),
      findMany: vi.fn().mockResolvedValue(rows.events ?? []),
      deleteMany: vi.fn().mockResolvedValue({ count: rows.events?.length ?? 0 }),
    },
    session: {
      findMany: vi.fn().mockResolvedValue(rows.sessions ?? []),
      deleteMany: vi.fn().mockResolvedValue({
        count: (rows.sessions ?? []).filter((s) => s.seedBatch != null).length,
      }),
    },
    sessionSpeaker: {
      findMany: vi.fn().mockResolvedValue(rows.speakers ?? []),
      deleteMany: vi.fn().mockResolvedValue({
        count: (rows.speakers ?? []).filter((s) => s.seedBatch != null).length,
      }),
    },
    ticketType: {
      findMany: vi.fn().mockResolvedValue(rows.tickets ?? []),
      deleteMany: vi.fn().mockResolvedValue({
        count: (rows.tickets ?? []).filter((t) => t.seedBatch != null).length,
      }),
    },
    sponsor: {
      findMany: vi.fn().mockResolvedValue(rows.sponsors ?? []),
      deleteMany: vi.fn().mockResolvedValue({
        count: (rows.sponsors ?? []).filter((s) => s.seedBatch != null).length,
      }),
    },
    faqItem: {
      findMany: vi.fn().mockResolvedValue(rows.faqs ?? []),
      deleteMany: vi.fn().mockResolvedValue({
        count: (rows.faqs ?? []).filter((f) => f.seedBatch != null).length,
      }),
    },
    eventSponsor: {
      findMany: vi.fn().mockResolvedValue(inventory.eventSponsors ?? []),
      deleteMany: vi.fn().mockResolvedValue({
        count: (inventory.eventSponsors ?? []).filter((j) => j.eventId === event?.id)
          .length,
      }),
    },
    registration: {
      findMany: vi.fn().mockResolvedValue(inventory.registrations ?? []),
    },
    eventPolicy: {
      findMany: vi.fn().mockResolvedValue(inventory.eventPolicies ?? []),
    },
    ticketOrder: {
      findMany: vi.fn().mockResolvedValue(inventory.ticketOrders ?? []),
    },
    sessionSignup: {
      findMany: vi.fn().mockResolvedValue(inventory.sessionSignups ?? []),
    },
    sessionAttendanceEvidence: {
      findMany: vi.fn().mockResolvedValue(inventory.sessionAttendanceEvidence ?? []),
    },
    offsiteEvent: {
      findMany: vi.fn().mockResolvedValue(inventory.offsiteEvents ?? []),
    },
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => Promise<unknown>) =>
    fn(db)
  );
  return db as unknown as PurgeSeededDb & typeof db;
}

describe("isApplyRequested — dry run by default", () => {
  it("is false when --apply is absent (dry-run is the default)", () => {
    expect(isApplyRequested([])).toBe(false);
    expect(isApplyRequested(["node", "scripts/purge-seeded.ts"])).toBe(false);
    expect(
      isApplyRequested(["--event", "all-things-ai-2027", "--batch", BATCH])
    ).toBe(false);
    expect(isApplyRequested(["--dry-run"])).toBe(false);
  });

  it("is true only when --apply is present", () => {
    expect(isApplyRequested(["--apply"])).toBe(true);
    expect(
      isApplyRequested(["--event", "x", "--batch", BATCH, "--apply"])
    ).toBe(true);
  });
});

describe("seedBatchEqualsWhere — never matches null", () => {
  it("keys equality to the supplied batch id and asserts IS NOT NULL", () => {
    const where = seedBatchEqualsWhere(BATCH);
    expect(where.seedBatch).toBe(BATCH);
    expect(where.NOT).toEqual({ seedBatch: null });
  });

  it("serialized where-clause never contains a null seedBatch match", () => {
    const where = seedBatchEqualsWhere(BATCH);
    expect(whereMatchesNullSeedBatch(where)).toBe(false);
  });

  it("throws rather than matching everything when the batch id is missing", () => {
    expect(() => seedBatchEqualsWhere("")).toThrow(/required/);
    expect(() => seedBatchEqualsWhere("   ")).toThrow(/required/);
  });

  it("list-without-batch still excludes null (not: null), never equals null", () => {
    const where = seedBatchListWhere(undefined);
    expect(where).toEqual({ seedBatch: { not: null } });
    expect(JSON.stringify(where)).not.toMatch(/"equals":null/);
  });

  it("empty-string batch id throws rather than listing every marked row", () => {
    expect(() => seedBatchListWhere("")).toThrow(/required/);
  });

  it("purgeSeededWhere is the same never-null equality", () => {
    expect(purgeSeededWhere(BATCH)).toEqual(seedBatchEqualsWhere(BATCH));
  });
});

describe("purge-seeded arg parsing", () => {
  it("defaults apply to false", () => {
    const args = parsePurgeSeededArgs([
      "--event",
      "all-things-ai-2027",
      "--batch",
      BATCH,
    ]);
    expect(args.apply).toBe(false);
    expect(args.eventSlug).toBe("all-things-ai-2027");
    expect(args.batchId).toBe(BATCH);
  });

  it("requires --event and --batch", () => {
    expect(validatePurgeSeededArgs({ apply: false })).toMatch(/Usage:/);
    expect(
      validatePurgeSeededArgs({ apply: false, eventSlug: "x" })
    ).toMatch(/Usage:/);
    expect(
      validatePurgeSeededArgs({ apply: false, batchId: BATCH })
    ).toMatch(/Usage:/);
    expect(
      validatePurgeSeededArgs({
        apply: false,
        eventSlug: "x",
        batchId: BATCH,
      })
    ).toBeNull();
  });
});

describe("isForbiddenProductionHost — production markers", () => {
  it("refuses the noisy-wildflower and ATA production hosts without SEED_FORCE", () => {
    expect(isForbiddenProductionHost(PROD_NOISY_POOLED, undefined)).toBe(true);
    expect(isForbiddenProductionHost(ATA_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(ATA_URL, "1")).toBe(false);
    expect(isForbiddenProductionHost(NONPROD_URL, undefined)).toBe(false);
  });
});

describe("runPurgeSeeded — deletion selection (mock Prisma)", () => {
  const seededRows = {
    sessions: [
      {
        id: "ses_1",
        title: "The Future of AI Agents",
        seedBatch: BATCH,
        event: { slug: "all-things-ai-2027" },
      },
    ],
    tickets: [
      {
        id: "tt_1",
        name: "Early Bird",
        seedBatch: BATCH,
        event: { slug: "all-things-ai-2027" },
      },
    ],
    faqs: [
      {
        id: "faq_1",
        question: "Is parking available?",
        seedBatch: BATCH,
        event: { slug: "all-things-ai-2027" },
      },
    ],
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("dry run calls NO delete method at all", async () => {
    const db = mockPurgeDb({ rows: seededRows });
    const result = await runPurgeSeeded({
      apply: false,
      eventSlug: "all-things-ai-2027",
      batchId: BATCH,
      databaseUrl: NONPROD_URL,
      db,
    });
    expect(result.applied).toBe(false);
    expect(result.exitCode).toBe(0);
    expect(result.rows.length).toBe(3);
    expect(db.session.deleteMany).not.toHaveBeenCalled();
    expect(db.ticketType.deleteMany).not.toHaveBeenCalled();
    expect(db.faqItem.deleteMany).not.toHaveBeenCalled();
    expect(db.event.deleteMany).not.toHaveBeenCalled();
    expect(db.sponsor.deleteMany).not.toHaveBeenCalled();
    expect(db.sessionSpeaker.deleteMany).not.toHaveBeenCalled();
  });

  it("APPLY against an empty set aborts instead of succeeding", async () => {
    const db = mockPurgeDb({ rows: {} });
    const result = await runPurgeSeeded({
      apply: true,
      eventSlug: "all-things-ai-2027",
      batchId: BATCH,
      databaseUrl: NONPROD_URL,
      db,
    });
    expect(result.exitCode).toBe(1);
    expect(result.applied).toBe(false);
    expect(result.message).toMatch(/empty/i);
    expect(db.session.deleteMany).not.toHaveBeenCalled();
  });

  it("REFUSED: --apply against a production host never deletes", async () => {
    const db = mockPurgeDb({ rows: seededRows });
    const result = await runPurgeSeeded({
      apply: true,
      eventSlug: "all-things-ai-2027",
      batchId: BATCH,
      databaseUrl: PROD_NOISY_POOLED,
      seedForce: undefined,
      db,
    });
    expect(result.exitCode).toBe(1);
    expect(result.message).toMatch(/REFUSED/);
    expect(db.event.findUnique).not.toHaveBeenCalled();
    expect(db.session.deleteMany).not.toHaveBeenCalled();
  });

  it("apply deleteMany where-clause always includes the batch id and never null", async () => {
    const db = mockPurgeDb({ rows: seededRows });
    const result = await runPurgeSeeded({
      apply: true,
      eventSlug: "all-things-ai-2027",
      batchId: BATCH,
      databaseUrl: NONPROD_URL,
      db,
    });
    expect(result.applied).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.session.deleteMany).toHaveBeenCalled();
    expect(db.ticketType.deleteMany).toHaveBeenCalled();
    expect(db.faqItem.deleteMany).toHaveBeenCalled();
    expect(db.event.deleteMany).not.toHaveBeenCalled();

    for (const fn of [db.session.deleteMany, db.ticketType.deleteMany, db.faqItem.deleteMany]) {
      const arg = fn.mock.calls[0][0] as { where: Record<string, unknown> };
      const serialized = JSON.stringify(arg);
      expect(arg.where.seedBatch).toBe(BATCH);
      expect(arg.where.NOT).toEqual({ seedBatch: null });
      expect(whereMatchesNullSeedBatch(arg.where)).toBe(false);
      expect(serialized).not.toContain('"OR"');
    }
  });

  it("no slug, name, or date ever appears as a delete filter", async () => {
    const db = mockPurgeDb({ rows: seededRows });
    await runPurgeSeeded({
      apply: true,
      eventSlug: "all-things-ai-2027",
      batchId: BATCH,
      databaseUrl: NONPROD_URL,
      db,
    });
    const arg = db.session.deleteMany.mock.calls[0][0] as { where: Record<string, unknown> };
    const serialized = JSON.stringify(arg.where);
    expect(serialized).not.toMatch(/slug/i);
    expect(serialized).not.toMatch(/name/i);
    expect(serialized).not.toMatch(/date/i);
    expect(serialized).not.toContain("all-things-ai-2027");
    expect(serialized).not.toContain("The Future of AI Agents");
  });
});

describe("collectSeededRows — skips a null seedBatch even if a query leaked one", () => {
  it("drops rows whose seedBatch is null", async () => {
    const db = mockPurgeDb({
      rows: {
        sessions: [
          {
            id: "ses_real",
            title: "A real talk",
            seedBatch: null,
            event: { slug: "all-things-ai-2027" },
          },
          {
            id: "ses_seed",
            title: "A seeded talk",
            seedBatch: BATCH,
            event: { slug: "all-things-ai-2027" },
          },
        ],
      },
    });
    const rows = await collectSeededRows(db, {
      eventId: "evt_1",
      eventSlug: "all-things-ai-2027",
      batchId: BATCH,
    });
    expect(rows.map((r) => r.id)).toEqual(["ses_seed"]);
  });
});

describe("list-seeded arg parsing", () => {
  it("treats --event and --batch as optional filters", () => {
    expect(parseListSeededArgs([])).toEqual({
      eventSlug: undefined,
      batchId: undefined,
    });
    expect(parseListSeededArgs(["--event", "x", "--batch", BATCH])).toEqual({
      eventSlug: "x",
      batchId: BATCH,
    });
  });
});

describe("collectUnmarkedCounts — NULL is unmarked, not real", () => {
  it("counts null seedBatch rows as unmarked provenance", async () => {
    const db = mockPurgeDb({
      rows: {
        sessions: [
          {
            id: "ses_real",
            title: "A real talk",
            seedBatch: null,
            event: { slug: "all-things-ai-2027" },
          },
          {
            id: "ses_seed",
            title: "A seeded talk",
            seedBatch: BATCH,
            event: { slug: "all-things-ai-2027" },
          },
        ],
        tickets: [
          {
            id: "tt_unmarked",
            name: "General Admission",
            seedBatch: null,
            event: { slug: "all-things-ai-2027" },
          },
        ],
      },
    });
    const counts = await collectUnmarkedCounts(db, {
      eventId: "evt_1",
      eventSlug: "all-things-ai-2027",
    });
    expect(counts.find((c) => c.model === "Session")?.count).toBe(1);
    expect(counts.find((c) => c.model === "TicketType")?.count).toBe(1);
    expect(counts.find((c) => c.model === "FaqItem")?.count).toBe(0);
    expect(describeSeedBatch(null)).toBe(UNMARKED_PROVENANCE);
    expect(describeSeedBatch(BATCH)).not.toBe(UNMARKED_PROVENANCE);
  });
});

describe("runPurgeSeeded — Event cascade safety", () => {
  it("dry run surfaces a blocked event with unmarked descendants and deletes nothing", async () => {
    const db = mockPurgeDb({
      rows: {
        events: [
          {
            id: "evt_1",
            slug: "all-things-ai-2027",
            name: "ATA 2027",
            seedBatch: BATCH,
          },
        ],
        sessions: [
          {
            id: "ses_unmarked",
            title: "Organizer-added talk",
            seedBatch: null,
            event: { slug: "all-things-ai-2027" },
          },
        ],
      },
    });
    const result = await runPurgeSeeded({
      apply: false,
      eventSlug: "all-things-ai-2027",
      batchId: BATCH,
      databaseUrl: NONPROD_URL,
      db,
    });
    expect(result.applied).toBe(false);
    expect(result.exitCode).toBe(0);
    expect(result.blockedEvents).toHaveLength(1);
    expect(result.blockedEvents[0].unmarkedDescendants.some((d) => d.model === "Session")).toBe(
      true
    );
    expect(result.message).toMatch(/APPLY would be refused/i);
    const report = formatPurgeReport(result).join("\n");
    expect(report).toMatch(/Blocked events/);
    expect(report).toMatch(UNMARKED_PROVENANCE);
    expect(report).toMatch(/Rows to delete by table/);
    expect(db.event.deleteMany).not.toHaveBeenCalled();
    expect(db.session.deleteMany).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("APPLY refuses when a seeded event has unmarked descendants", async () => {
    const db = mockPurgeDb({
      rows: {
        events: [
          {
            id: "evt_1",
            slug: "all-things-ai-2027",
            name: "ATA 2027",
            seedBatch: BATCH,
          },
        ],
        faqs: [
          {
            id: "faq_1",
            question: "Is parking available?",
            seedBatch: BATCH,
            event: { slug: "all-things-ai-2027" },
          },
        ],
      },
      inventory: {
        registrations: [{ id: "reg_1", eventId: "evt_1" }],
      },
    });
    const result = await runPurgeSeeded({
      apply: true,
      eventSlug: "all-things-ai-2027",
      batchId: BATCH,
      databaseUrl: NONPROD_URL,
      db,
    });
    expect(result.applied).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.message).toMatch(/APPLY refused/);
    expect(result.blockedEvents[0].unmarkedDescendants.some((d) => d.model === "Registration")).toBe(
      true
    );
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.event.deleteMany).not.toHaveBeenCalled();
    expect(db.faqItem.deleteMany).not.toHaveBeenCalled();
  });

  it("never Event.deleteMany even when the event is marked and descendants are clean", async () => {
    const db = mockPurgeDb({
      rows: {
        events: [
          {
            id: "evt_1",
            slug: "demo-event",
            name: "Demo",
            seedBatch: BATCH,
          },
        ],
        faqs: [
          {
            id: "faq_1",
            question: "Is parking available?",
            seedBatch: BATCH,
            event: { slug: "demo-event" },
          },
        ],
      },
    });
    const result = await runPurgeSeeded({
      apply: true,
      eventSlug: "all-things-ai-2027",
      batchId: BATCH,
      databaseUrl: NONPROD_URL,
      db,
    });
    expect(result.applied).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.deleted.Event).toBe(0);
    expect(result.deleted.FaqItem).toBe(1);
    expect(db.event.deleteMany).not.toHaveBeenCalled();
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });
});

describe("runPurgeSeeded — session unmarked descendants", () => {
  it("refuses APPLY when a seeded session has an unmarked speaker", async () => {
    const db = mockPurgeDb({
      rows: {
        sessions: [
          {
            id: "ses_1",
            title: "The Future of AI Agents",
            seedBatch: BATCH,
            event: { slug: "all-things-ai-2027" },
          },
        ],
        speakers: [
          {
            id: "spk_unmarked",
            name: "Later-added speaker",
            seedBatch: null,
            session: { event: { slug: "all-things-ai-2027" } },
          },
        ],
      },
    });
    const result = await runPurgeSeeded({
      apply: true,
      eventSlug: "all-things-ai-2027",
      batchId: BATCH,
      databaseUrl: NONPROD_URL,
      db,
    });
    expect(result.applied).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.blockedSessions).toHaveLength(1);
    expect(db.session.deleteMany).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe("runPurgeSeeded — Sponsor RESTRICT and transaction", () => {
  it("deletes this event's EventSponsor join and skips a globally-referenced Sponsor", async () => {
    const db = mockPurgeDb({
      rows: {
        sponsors: [
          {
            id: "sp_1",
            companyName: "Acme",
            seedBatch: BATCH,
            events: [
              { event: { slug: "all-things-ai-2027" } },
              { event: { slug: "other-event" } },
            ],
          },
        ],
        faqs: [
          {
            id: "faq_1",
            question: "Is parking available?",
            seedBatch: BATCH,
            event: { slug: "all-things-ai-2027" },
          },
        ],
      },
      inventory: {
        eventSponsors: [
          {
            id: "es_this",
            eventId: "evt_1",
            sponsorId: "sp_1",
            event: { slug: "all-things-ai-2027" },
          },
          {
            id: "es_other",
            eventId: "evt_other",
            sponsorId: "sp_1",
            event: { slug: "other-event" },
          },
        ],
      },
    });
    const result = await runPurgeSeeded({
      apply: true,
      eventSlug: "all-things-ai-2027",
      batchId: BATCH,
      databaseUrl: NONPROD_URL,
      db,
    });
    expect(result.applied).toBe(true);
    expect(result.restrictConstrained.some((r) => r.model === "Sponsor")).toBe(true);
    expect(db.sponsor.deleteMany).not.toHaveBeenCalled();
    expect(db.eventSponsor.deleteMany).toHaveBeenCalled();
    const joinArg = db.eventSponsor.deleteMany.mock.calls[0][0] as {
      where: { id: { in: string[] } };
    };
    expect(joinArg.where.id.in).toEqual(["es_this"]);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.event.deleteMany).not.toHaveBeenCalled();
  });

  it("skips a TicketType referenced by a Registration (RESTRICT)", async () => {
    const db = mockPurgeDb({
      rows: {
        tickets: [
          {
            id: "tt_1",
            name: "Early Bird",
            seedBatch: BATCH,
            event: { slug: "all-things-ai-2027" },
          },
        ],
        faqs: [
          {
            id: "faq_1",
            question: "Is parking available?",
            seedBatch: BATCH,
            event: { slug: "all-things-ai-2027" },
          },
        ],
      },
      inventory: {
        registrations: [{ id: "reg_1", ticketTypeId: "tt_1" }],
      },
    });
    const result = await runPurgeSeeded({
      apply: true,
      eventSlug: "all-things-ai-2027",
      batchId: BATCH,
      databaseUrl: NONPROD_URL,
      db,
    });
    expect(result.applied).toBe(true);
    expect(result.restrictConstrained.some((r) => r.model === "TicketType")).toBe(true);
    expect(db.ticketType.deleteMany).not.toHaveBeenCalled();
    expect(db.faqItem.deleteMany).toHaveBeenCalled();
  });
});
