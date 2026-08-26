/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Sensors for #1425 seed provenance (findSeededRowsForEvent + publish gate).
 *
 * Mutation-test expectation: treating a null seedBatch as seeded, returning
 * [] when a child query throws, or allowing PUBLISHED without
 * publishWithSeededRows: true when rows exist, must turn the matching
 * case red.
 */

import { describe, expect, it } from "vitest";
import {
  assertEventMayPublish,
  findSeededRowsForEvent,
  formatSeededPublishBlockMessage,
  isSeededProvenance,
  isSeededPublishBlockedMessage,
  SEEDED_BATCH_WHERE,
  SEEDED_PUBLISH_BLOCKED_PREFIX,
  SEEDED_PUBLISH_CHECK_FAILED_PREFIX,
  seededBadgeLabel,
  type SeededEventRow,
  type SeedProvenanceDb,
} from "@/lib/seed-provenance";

const BATCH = "seed-demo:20260819T170532Z:a3f9c1d2";

type FindManyCall = { model: string; args: { where?: Record<string, unknown> } };

function applyNotNullSeedBatch<T extends { seedBatch: string | null }>(
  records: T[],
  where: Record<string, unknown> | undefined
): T[] {
  const seedWhere = where?.seedBatch as { not?: null } | string | undefined;
  if (
    seedWhere &&
    typeof seedWhere === "object" &&
    seedWhere.not === null
  ) {
    return records.filter((row) => row.seedBatch != null);
  }
  return records;
}

function mockDb(rows?: {
  event?: {
    id: string;
    name: string;
    slug: string;
    seedBatch: string | null;
  } | null;
  sessions?: Array<{ id: string; title: string; seedBatch: string | null }>;
  speakers?: Array<{ id: string; name: string; seedBatch: string | null }>;
  tickets?: Array<{ id: string; name: string; seedBatch: string | null }>;
  sponsors?: Array<{
    id: string;
    companyName: string;
    seedBatch: string | null;
  }>;
  faqs?: Array<{ id: string; question: string; seedBatch: string | null }>;
  throwOn?: "session" | "event";
}): SeedProvenanceDb & { findManyCalls: FindManyCall[] } {
  const findManyCalls: FindManyCall[] = [];
  const capture =
    <T extends { seedBatch: string | null }>(model: string, records: T[]) =>
    async (args: unknown) => {
      const typed = (args ?? {}) as FindManyCall["args"];
      findManyCalls.push({ model, args: typed });
      if (rows?.throwOn === "session" && model === "session") {
        throw new Error("session findMany exploded");
      }
      return applyNotNullSeedBatch(records, typed.where);
    };

  return {
    findManyCalls,
    event: {
      findUnique: async () => {
        if (rows?.throwOn === "event") {
          throw new Error("event findUnique exploded");
        }
        return rows?.event === undefined
          ? {
              id: "evt_1",
              name: "Cosmic",
              slug: "cosmic-2027",
              seedBatch: null,
            }
          : rows.event;
      },
    },
    session: { findMany: capture("session", rows?.sessions ?? []) },
    sessionSpeaker: { findMany: capture("sessionSpeaker", rows?.speakers ?? []) },
    ticketType: { findMany: capture("ticketType", rows?.tickets ?? []) },
    sponsor: { findMany: capture("sponsor", rows?.sponsors ?? []) },
    faqItem: { findMany: capture("faqItem", rows?.faqs ?? []) },
  };
}

describe("isSeededProvenance / seededBadgeLabel", () => {
  it("treats any non-null string as seeded, including an empty stamp (fail closed)", () => {
    expect(isSeededProvenance(BATCH)).toBe(true);
    expect(isSeededProvenance(null)).toBe(false);
    expect(isSeededProvenance(undefined)).toBe(false);
    expect(isSeededProvenance("")).toBe(true);
    expect(seededBadgeLabel(BATCH)).toBe("Seeded");
    expect(seededBadgeLabel(null)).toBeNull();
    expect(seededBadgeLabel("")).toBe("Seeded");
  });
});

describe("findSeededRowsForEvent", () => {
  it("returns seeded rows across Event and the five child models", async () => {
    const db = mockDb({
      event: {
        id: "evt_1",
        name: "Cosmic",
        slug: "cosmic-2027",
        seedBatch: BATCH,
      },
      sessions: [
        { id: "ses_1", title: "Opening Keynote", seedBatch: BATCH },
      ],
      speakers: [
        { id: "spk_1", name: "Ada Demo", seedBatch: BATCH },
      ],
      tickets: [
        { id: "tt_1", name: "General Admission", seedBatch: BATCH },
      ],
      sponsors: [
        { id: "sp_1", companyName: "Acme Demo Sponsors", seedBatch: BATCH },
      ],
      faqs: [
        { id: "faq_1", question: "Where is parking?", seedBatch: BATCH },
      ],
    });

    const rows = await findSeededRowsForEvent(db, "evt_1");
    expect(rows.map((r) => r.model)).toEqual([
      "Event",
      "Session",
      "SessionSpeaker",
      "TicketType",
      "Sponsor",
      "FaqItem",
    ]);
    expect(rows.map((r) => r.id)).toEqual([
      "evt_1",
      "ses_1",
      "spk_1",
      "tt_1",
      "sp_1",
      "faq_1",
    ]);
    expect(rows.every((r) => r.seedBatch === BATCH)).toBe(true);
    expect(rows.find((r) => r.model === "Session")?.label).toBe(
      "Opening Keynote"
    );

    for (const call of db.findManyCalls) {
      expect(call.args.where).toMatchObject(SEEDED_BATCH_WHERE);
      expect(JSON.stringify(call.args.where)).not.toMatch(/"equals":null/);
    }
    const sessionCall = db.findManyCalls.find((c) => c.model === "session");
    expect(sessionCall?.args.where).toMatchObject({ eventId: "evt_1" });
    const speakerCall = db.findManyCalls.find(
      (c) => c.model === "sessionSpeaker"
    );
    expect(speakerCall?.args.where).toMatchObject({
      session: { eventId: "evt_1" },
    });
    const sponsorCall = db.findManyCalls.find((c) => c.model === "sponsor");
    expect(sponsorCall?.args.where).toMatchObject({
      events: { some: { eventId: "evt_1" } },
    });
  });

  it("returns empty when every row is unmarked (null seedBatch)", async () => {
    const db = mockDb({
      event: {
        id: "evt_1",
        name: "Cosmic",
        slug: "cosmic-2027",
        seedBatch: null,
      },
      sessions: [
        { id: "ses_real", title: "A real talk", seedBatch: null },
      ],
      speakers: [{ id: "spk_real", name: "Real Speaker", seedBatch: null }],
      tickets: [{ id: "tt_real", name: "VIP", seedBatch: null }],
      sponsors: [
        { id: "sp_real", companyName: "Real Co", seedBatch: null },
      ],
      faqs: [{ id: "faq_real", question: "Real Q", seedBatch: null }],
    });

    const rows = await findSeededRowsForEvent(db, "evt_1");
    expect(rows).toEqual([]);
  });

  it("drops a null seedBatch even if a query leaked one, but treats an empty stamp as seeded", async () => {
    const db = mockDb({
      sessions: [
        { id: "ses_real", title: "A real talk", seedBatch: null },
        { id: "ses_empty", title: "Empty stamp", seedBatch: "" },
        { id: "ses_seed", title: "A seeded talk", seedBatch: BATCH },
      ],
    });
    const rows = await findSeededRowsForEvent(db, "evt_1");
    expect(rows.map((r) => r.id)).toEqual(["ses_empty", "ses_seed"]);
  });

  it("does not treat an event with no child rows as seeded", async () => {
    const db = mockDb();
    const rows = await findSeededRowsForEvent(db, "evt_1");
    expect(rows).toEqual([]);
  });
});

describe("assertEventMayPublish", () => {
  it("allows publish when there are zero seeded rows (no override needed)", async () => {
    const db = mockDb();
    await expect(assertEventMayPublish(db, "evt_1")).resolves.toEqual([]);
  });

  it("refuses publish when seeded rows exist and no override is passed", async () => {
    const db = mockDb({
      sessions: [
        { id: "ses_1", title: "Opening Keynote", seedBatch: BATCH },
      ],
    });
    await expect(assertEventMayPublish(db, "evt_1")).rejects.toThrow(
      SEEDED_PUBLISH_BLOCKED_PREFIX
    );
    await expect(assertEventMayPublish(db, "evt_1")).rejects.toThrow(
      /Session "Opening Keynote" \[ses_1\]/
    );
  });

  it("allows publish only when publishWithSeededRows is strictly true", async () => {
    const db = mockDb({
      sessions: [
        { id: "ses_1", title: "Opening Keynote", seedBatch: BATCH },
      ],
    });
    await expect(
      assertEventMayPublish(db, "evt_1", { publishWithSeededRows: true })
    ).resolves.toEqual([
      expect.objectContaining({ id: "ses_1", model: "Session" }),
    ]);
    await expect(
      assertEventMayPublish(db, "evt_1", { publishWithSeededRows: false })
    ).rejects.toThrow(SEEDED_PUBLISH_BLOCKED_PREFIX);
    await expect(
      assertEventMayPublish(db, "evt_1", {
        publishWithSeededRows: "true" as unknown as boolean,
      })
    ).rejects.toThrow(SEEDED_PUBLISH_BLOCKED_PREFIX);
  });

  it("fail-closes when the seeded-row query throws (never treats failure as empty)", async () => {
    const db = mockDb({ throwOn: "session" });
    await expect(assertEventMayPublish(db, "evt_1")).rejects.toThrow(
      SEEDED_PUBLISH_CHECK_FAILED_PREFIX
    );
    await expect(
      assertEventMayPublish(db, "evt_1", { publishWithSeededRows: true })
    ).rejects.toThrow(SEEDED_PUBLISH_CHECK_FAILED_PREFIX);
  });
});

describe("formatSeededPublishBlockMessage", () => {
  it("lists model, label, id, and seedBatch so the caller can review rows", () => {
    const rows: SeededEventRow[] = [
      {
        model: "TicketType",
        id: "tt_1",
        seedBatch: BATCH,
        label: "General Admission",
      },
    ];
    const message = formatSeededPublishBlockMessage(rows);
    expect(isSeededPublishBlockedMessage(message)).toBe(true);
    expect(message).toContain('TicketType "General Admission" [tt_1]');
    expect(message).toContain(BATCH);
    expect(message).toContain("publishWithSeededRows");
  });
});
