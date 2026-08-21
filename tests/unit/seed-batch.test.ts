/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1364 — row-level seedBatch provenance.
 *
 * (a) batch-id format
 * (b) every seed entrypoint assigns a batch (coverage)
 * (c) every write of a seedBatch model includes the field
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  collectSeededRows,
  collectUnmarkedCounts,
  parseListSeededArgs,
  type ListSeededDb,
} from "../../scripts/list-seeded";
import {
  describeSeedBatch,
  isSeedBatchId,
  makeSeedBatch,
  SEED_BATCH_ID_RE,
  SEED_BATCH_MODELS,
  seedBatchEqualsWhere,
  seedBatchListWhere,
  UNMARKED_PROVENANCE,
} from "../../scripts/seed-batch";

const ROOT = path.resolve(__dirname, "../..");

function listSeedEntrypoints(): string[] {
  const files = [path.join(ROOT, "prisma/seed.ts")];
  for (const name of readdirSync(path.join(ROOT, "scripts"))) {
    if (!name.startsWith("seed-") || !name.endsWith(".ts")) continue;
    // Helper, not a seeder.
    if (name === "seed-batch.ts") continue;
    files.push(path.join(ROOT, "scripts", name));
  }
  return files.sort();
}

describe("makeSeedBatch format", () => {
  it("is <script-id>:<YYYYMMDDTHHMMSSZ>:<8-hex>", () => {
    const id = makeSeedBatch(
      "seed-demo",
      new Date("2026-08-19T17:05:32.123Z"),
      "a3f9c1d2"
    );
    expect(id).toBe("seed-demo:20260819T170532Z:a3f9c1d2");
    expect(SEED_BATCH_ID_RE.test(id)).toBe(true);
    expect(isSeedBatchId(id)).toBe(true);
  });

  it("distinguishes two runs of the same script", () => {
    const a = makeSeedBatch(
      "seed-demo",
      new Date("2026-08-19T17:05:32.000Z"),
      "aaaaaaaa"
    );
    const b = makeSeedBatch(
      "seed-demo",
      new Date("2026-08-19T17:05:32.000Z"),
      "bbbbbbbb"
    );
    expect(a).not.toBe(b);
  });

  it("rejects a blank or punctuated script id", () => {
    expect(() => makeSeedBatch("")).toThrow(/invalid seed script id/);
    expect(() => makeSeedBatch("seed:demo")).toThrow(/invalid seed script id/);
    expect(() => makeSeedBatch("SEED DEMO")).toThrow(/invalid seed script id/);
  });

  it("isSeedBatchId is false for null/empty/real-looking junk", () => {
    expect(isSeedBatchId(null)).toBe(false);
    expect(isSeedBatchId(undefined)).toBe(false);
    expect(isSeedBatchId("")).toBe(false);
    expect(isSeedBatchId("real-content")).toBe(false);
  });

  it("describeSeedBatch names null as unmarked provenance, not real", () => {
    expect(describeSeedBatch(null)).toBe(UNMARKED_PROVENANCE);
    expect(describeSeedBatch(undefined)).toBe(UNMARKED_PROVENANCE);
    expect(describeSeedBatch("")).toBe(UNMARKED_PROVENANCE);
    expect(describeSeedBatch("seed-demo:20260819T170532Z:a3f9c1d2")).toBe(
      "seed-demo:20260819T170532Z:a3f9c1d2"
    );
  });

  it("seedBatchListWhere throws on an empty string instead of selecting all marked rows", () => {
    expect(() => seedBatchListWhere("")).toThrow(/required/);
  });

  it("seedBatchEqualsWhere refuses a non-canonical batch id", () => {
    expect(() => seedBatchEqualsWhere("real-content")).toThrow(
      /invalid seed batch id/
    );
    expect(() => seedBatchListWhere("not-a-batch")).toThrow(
      /invalid seed batch id/
    );
  });

  it("keys equality to the supplied batch id and asserts IS NOT NULL", () => {
    const batch = "seed-demo:20260819T170532Z:a3f9c1d2";
    const where = seedBatchEqualsWhere(batch);
    expect(where.seedBatch).toBe(batch);
    expect(where.NOT).toEqual({ seedBatch: null });
  });

  it("list-without-batch still excludes null (not: null), never equals null", () => {
    const where = seedBatchListWhere(undefined);
    expect(where).toEqual({ seedBatch: { not: null } });
    expect(JSON.stringify(where)).not.toMatch(/"equals":null/);
  });

  it("names the six models the column lives on", () => {
    expect([...SEED_BATCH_MODELS]).toEqual([
      "Event",
      "Session",
      "SessionSpeaker",
      "TicketType",
      "Sponsor",
      "FaqItem",
    ]);
  });
});

describe("seed script coverage", () => {
  it("discovers every prisma/seed.ts and scripts/seed-*.ts entrypoint", () => {
    const files = listSeedEntrypoints();
    expect(files.length).toBeGreaterThanOrEqual(13);
    expect(files.some((f) => f.endsWith("prisma/seed.ts"))).toBe(true);
    expect(files.some((f) => f.endsWith("scripts/seed-demo.ts"))).toBe(true);
    expect(files.some((f) => f.endsWith("scripts/seed-batch.ts"))).toBe(false);
  });

  it("every seed entrypoint calls makeSeedBatch", () => {
    const missing: string[] = [];
    for (const file of listSeedEntrypoints()) {
      const src = readFileSync(file, "utf8");
      if (!/\bmakeSeedBatch\s*\(/.test(src)) {
        missing.push(path.relative(ROOT, file));
      }
    }
    expect(missing).toEqual([]);
  });

  it("every create/createMany/upsert of a seedBatch model assigns seedBatch", () => {
    const callRe =
      /\b(?:prisma|db)\.(event|session|sessionSpeaker|ticketType|sponsor|faqItem)\.(create|createMany|upsert)\s*\(/g;
    const failures: string[] = [];
    for (const file of listSeedEntrypoints()) {
      const src = readFileSync(file, "utf8");
      const rel = path.relative(ROOT, file);
      let match: RegExpExecArray | null;
      const re = new RegExp(callRe);
      while ((match = re.exec(src))) {
        const window = src.slice(match.index, match.index + 400);
        if (!/\bseedBatch\b/.test(window)) {
          failures.push(`${rel} ${match[1]}.${match[2]}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

describe("All Things AI 2026 archive is unmarked real data", () => {
  it("does not stamp the archive event/sessions/speakers while invented fixtures are stamped", () => {
    const src = readFileSync(path.join(ROOT, "prisma/seed.ts"), "utf8");
    const marker = "2026 ARCHIVE EVENT";
    const idx = src.indexOf(marker);
    expect(idx).toBeGreaterThan(0);
    const fixtures = src.slice(0, idx);
    const archive = src.slice(idx);

    const fixtureEvent = fixtures.slice(
      fixtures.lastIndexOf("prisma.event.create"),
      fixtures.indexOf("name: 'All Things AI 2027'")
    );
    expect(fixtureEvent).toMatch(/\bseedBatch\s*,/);
    expect(fixtureEvent).not.toMatch(/\bseedBatch\s*:\s*null\b/);

    const archiveEvent = archive.slice(
      archive.indexOf("prisma.event.create"),
      archive.indexOf("name: 'All Things AI 2026'")
    );
    expect(archiveEvent).toMatch(/\bseedBatch\s*:\s*null\b/);
    expect(archiveEvent).not.toMatch(/\bseedBatch\s*,/);

    expect(fixtures).toMatch(
      /prisma\.session\.create\(\{[\s\S]{0,200}\bseedBatch\s*,/
    );

    const sessionStart = archive.indexOf("prisma.session.create");
    expect(sessionStart).toBeGreaterThan(0);
    const sessionWindow = archive.slice(sessionStart, sessionStart + 600);
    expect(sessionWindow).toMatch(/\bseedBatch\s*:\s*null\b/);
    expect(sessionWindow).not.toMatch(/\bseedBatch\s*,/);

    // Speakers live on Session rows; the archive path must not create
    // SessionSpeaker rows (those would also need to stay unmarked).
    expect(archive).not.toMatch(
      /(?:prisma|db)\.sessionSpeaker\.(create|createMany|upsert)\s*\(/
    );
    expect(sessionWindow).toMatch(/\bspeakerName\b/);
  });
});

const LIST_BATCH = "seed-demo:20260819T170532Z:a3f9c1d2";

function mockListDb(rows?: {
  events?: Array<{
    id: string;
    slug: string;
    name: string;
    seedBatch: string | null;
  }>;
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
}): ListSeededDb {
  return {
    event: {
      findUnique: async () => ({ id: "evt_1", slug: "all-things-ai-2027" }),
      findMany: async () => rows?.events ?? [],
    },
    session: { findMany: async () => rows?.sessions ?? [] },
    sessionSpeaker: { findMany: async () => rows?.speakers ?? [] },
    ticketType: { findMany: async () => rows?.tickets ?? [] },
    sponsor: { findMany: async () => rows?.sponsors ?? [] },
    faqItem: { findMany: async () => rows?.faqs ?? [] },
  };
}

describe("collectSeededRows — skips a null seedBatch even if a query leaked one", () => {
  it("drops rows whose seedBatch is null", async () => {
    const db = mockListDb({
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
          seedBatch: LIST_BATCH,
          event: { slug: "all-things-ai-2027" },
        },
      ],
    });
    const rows = await collectSeededRows(db, {
      eventId: "evt_1",
      eventSlug: "all-things-ai-2027",
      batchId: LIST_BATCH,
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
    expect(
      parseListSeededArgs(["--event", "x", "--batch", LIST_BATCH])
    ).toEqual({
      eventSlug: "x",
      batchId: LIST_BATCH,
    });
  });
});

describe("collectUnmarkedCounts — NULL is unmarked, not real", () => {
  it("counts null seedBatch rows as unmarked provenance", async () => {
    const db = mockListDb({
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
          seedBatch: LIST_BATCH,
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
    });
    const counts = await collectUnmarkedCounts(db, {
      eventId: "evt_1",
      eventSlug: "all-things-ai-2027",
    });
    expect(counts.find((c) => c.model === "Session")?.count).toBe(1);
    expect(counts.find((c) => c.model === "TicketType")?.count).toBe(1);
    expect(counts.find((c) => c.model === "FaqItem")?.count).toBe(0);
    expect(describeSeedBatch(null)).toBe(UNMARKED_PROVENANCE);
    expect(describeSeedBatch(LIST_BATCH)).not.toBe(UNMARKED_PROVENANCE);
  });
});
