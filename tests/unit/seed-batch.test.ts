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
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  seedAllThingsAi2026Archive,
  seedAllThingsAi2027Event,
  seedAllThingsAi2027Sessions,
  type SeedBatchWriteClient,
} from "../../prisma/seed";
import {
  collectSeededRows,
  collectUnmarkedCounts,
  formatSeededListing,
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

const SEED_WRITE_MODELS = new Set([
  "event",
  "session",
  "sessionSpeaker",
  "ticketType",
  "sponsor",
  "faqItem",
]);
const SEED_WRITE_METHODS = new Set(["create", "createMany", "upsert"]);
const SEED_CLIENT_ROOTS = new Set(["prisma", "db"]);

function unwrapTsExpr(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function tsPropertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

function objectLiteralHasSeedBatch(obj: ts.ObjectLiteralExpression): boolean {
  return obj.properties.some((prop) => {
    if (ts.isShorthandPropertyAssignment(prop)) {
      return prop.name.text === "seedBatch";
    }
    if (ts.isPropertyAssignment(prop)) {
      return tsPropertyName(prop.name) === "seedBatch";
    }
    return false;
  });
}

function objectLiteralProp(
  obj: ts.ObjectLiteralExpression,
  name: string
): ts.Expression | undefined {
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) && tsPropertyName(prop.name) === name) {
      return prop.initializer;
    }
  }
  return undefined;
}

function isNestedFunctionScope(node: ts.Node): boolean {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node)
  );
}

function iifeReturnsAllHaveSeedBatch(
  fn: ts.ArrowFunction | ts.FunctionExpression
): boolean {
  if (!ts.isBlock(fn.body)) {
    return expressionHasSeedBatchInData(fn.body);
  }
  const returns: ts.ReturnStatement[] = [];
  const visit = (node: ts.Node) => {
    // Nested functions are a different scope — only this IIFE's returns count.
    if (isNestedFunctionScope(node)) return;
    if (ts.isReturnStatement(node)) {
      returns.push(node);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(fn.body);
  if (returns.length === 0) return false;
  return returns.every(
    (ret) =>
      ret.expression !== undefined &&
      expressionHasSeedBatchInData(ret.expression)
  );
}

function expressionHasSeedBatchInData(expr: ts.Expression): boolean {
  const unwrapped = unwrapTsExpr(expr);
  if (ts.isObjectLiteralExpression(unwrapped)) {
    return objectLiteralHasSeedBatch(unwrapped);
  }
  if (ts.isArrayLiteralExpression(unwrapped)) {
    if (unwrapped.elements.length === 0) return false;
    // Do not drop spreads before `every`: an unanalyzed spread (identifier,
    // call, etc.) may hide unstamped rows. Recurse into the spread source
    // when it is itself an analyzable expression.
    return unwrapped.elements.every((el) => {
      if (ts.isSpreadElement(el)) {
        return expressionHasSeedBatchInData(el.expression);
      }
      return expressionHasSeedBatchInData(el);
    });
  }
  if (ts.isCallExpression(unwrapped) && unwrapped.arguments.length === 0) {
    let callee = unwrapTsExpr(unwrapped.expression);
    if (ts.isParenthesizedExpression(callee)) {
      callee = unwrapTsExpr(callee.expression);
    }
    if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) {
      return iifeReturnsAllHaveSeedBatch(callee);
    }
  }
  return false;
}

function classifySeedWrite(
  call: ts.CallExpression
): { model: string; method: string } | null {
  if (!ts.isPropertyAccessExpression(call.expression)) return null;
  const method = call.expression.name.text;
  if (!SEED_WRITE_METHODS.has(method)) return null;
  if (!ts.isPropertyAccessExpression(call.expression.expression)) return null;
  const model = call.expression.expression.name.text;
  if (!SEED_WRITE_MODELS.has(model)) return null;
  const root = call.expression.expression.expression;
  if (!ts.isIdentifier(root) || !SEED_CLIENT_ROOTS.has(root.text)) return null;
  return { model, method };
}

function seedWriteDataExpression(
  call: ts.CallExpression,
  method: string
): ts.Expression | undefined {
  const arg0 = call.arguments[0];
  if (!arg0) return undefined;
  const obj = unwrapTsExpr(arg0);
  if (!ts.isObjectLiteralExpression(obj)) return undefined;
  if (method === "upsert") return objectLiteralProp(obj, "create");
  return objectLiteralProp(obj, "data");
}

function seedBatchWritesMissingField(
  source: string,
  filePath: string
): Array<{ line: number; model: string; method: string }> {
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const missing: Array<{ line: number; model: string; method: string }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const classified = classifySeedWrite(node);
      if (classified) {
        const dataExpr = seedWriteDataExpression(node, classified.method);
        if (!dataExpr || !expressionHasSeedBatchInData(dataExpr)) {
          const { line } = sourceFile.getLineAndCharacterOfPosition(
            node.getStart(sourceFile)
          );
          missing.push({
            line: line + 1,
            model: classified.model,
            method: classified.method,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return missing;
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

  it("isSeedBatchId refuses a lexical match whose timestamp is not a real calendar date", () => {
    expect(isSeedBatchId("seed:20269999T999999Z:deadbeef")).toBe(false);
    const minted = makeSeedBatch("seed-demo");
    expect(SEED_BATCH_ID_RE.test(minted)).toBe(true);
    expect(isSeedBatchId(minted)).toBe(true);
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
    const failures: string[] = [];
    for (const file of listSeedEntrypoints()) {
      const src = readFileSync(file, "utf8");
      const rel = path.relative(ROOT, file);
      for (const miss of seedBatchWritesMissingField(src, file)) {
        failures.push(`${rel}:${miss.line} ${miss.model}.${miss.method}`);
      }
    }
    expect(failures).toEqual([]);
  });
});

function formatSeedWriteMisses(
  filePath: string,
  misses: Array<{ line: number; model: string; method: string }>
): string[] {
  return misses.map((m) => `${filePath}:${m.line} ${m.model}.${m.method}`);
}

describe("AST write-coverage analyzer mutations", () => {
  it("fails a createMany data array that stamps one row and spreads unstamped rows", () => {
    const source = [
      "const unstampedRows = [{ slug: \"ghost\" }];",
      "prisma.event.createMany({ data: [{ seedBatch: \"b\" }, ...unstampedRows] });",
    ].join("\n");
    const filePath = "synthetic-spread.ts";
    const misses = seedBatchWritesMissingField(source, filePath);
    expect(formatSeedWriteMisses(filePath, misses)).toEqual([
      "synthetic-spread.ts:2 event.createMany",
    ]);
  });

  it("fails an IIFE data object when any return of that IIFE is unstamped", () => {
    const source = [
      "const flag = true;",
      "prisma.session.create({",
      "  data: (() => {",
      "    if (flag) return { seedBatch: \"b\", title: \"stamped\" };",
      "    return { title: \"unstamped\" };",
      "  })(),",
      "});",
    ].join("\n");
    const filePath = "synthetic-iife.ts";
    const misses = seedBatchWritesMissingField(source, filePath);
    expect(formatSeedWriteMisses(filePath, misses)).toEqual([
      "synthetic-iife.ts:2 session.create",
    ]);
  });

  it("passes stamped object-literal rows and an IIFE whose every return stamps seedBatch", () => {
    const source = [
      "const flag = true;",
      "prisma.event.createMany({",
      "  data: [{ seedBatch: \"b\", slug: \"a\" }, { seedBatch: \"b\", slug: \"c\" }],",
      "});",
      "prisma.session.create({",
      "  data: (() => {",
      "    const inner = () => ({ title: \"nested-unstamped\" });",
      "    void inner;",
      "    if (flag) return { seedBatch: \"b\", title: \"a\" };",
      "    return { seedBatch: \"b\", title: \"c\" };",
      "  })(),",
      "});",
    ].join("\n");
    expect(seedBatchWritesMissingField(source, "synthetic-ok.ts")).toEqual([]);
  });
});

function recordingSeedClient(): {
  writes: Array<{ model: string; data: Record<string, unknown> }>;
  client: SeedBatchWriteClient;
} {
  const writes: Array<{ model: string; data: Record<string, unknown> }> = [];
  let seq = 0;
  const create =
    (model: string) =>
    async (args: { data: object }) => {
      writes.push({ model, data: args.data as Record<string, unknown> });
      seq += 1;
      return { id: `${model}_${seq}` };
    };
  return {
    writes,
    client: {
      venue: { create: create("venue") },
      room: { create: create("room") },
      event: { create: create("event") },
      track: { create: create("track") },
      session: { create: create("session") },
    },
  };
}

describe("All Things AI 2026 archive is unmarked real data", () => {
  it("does not stamp the archive event/sessions/speakers while invented fixtures are stamped", async () => {
    const batch = makeSeedBatch(
      "seed",
      new Date("2026-08-19T17:05:32.000Z"),
      "a3f9c1d2"
    );
    const { writes, client } = recordingSeedClient();

    const invented = await seedAllThingsAi2027Event(client, {
      seedBatch: batch,
      venueId: "venue_rcc",
    });
    await seedAllThingsAi2027Sessions(client, {
      seedBatch: batch,
      eventId: invented.id,
      trackEngId: "tr_eng",
      trackBizId: "tr_biz",
      trackWorkshopId: "tr_ws",
      mainHallId: "room_main",
      breakoutAId: "room_a",
      breakoutBId: "room_b",
      expoHallId: "room_expo",
      workshopLabId: "room_lab",
    });
    const archive = await seedAllThingsAi2026Archive(client, {
      speakers: [
        {
          slug: "ada-lovelace",
          name: "Ada Lovelace",
          title: "Analyst",
          company: "Seed Speaker Co (ada-lovelace)",
          bio: "Fixture archive speaker bio.",
          image: "/speakers/ada.png",
        },
      ],
      sessions: [
        {
          slug: "opening",
          title: "Opening Keynote",
          speakers: [
            {
              name: "Ada Lovelace",
              title: "Analyst",
              company: "Seed Speaker Co (ada-lovelace)",
              speakerSlug: "ada-lovelace",
              bio: "Fixture archive speaker bio.",
            },
          ],
          day: "monday",
          date: "March 18, 2026",
          time: "12:00 PM – 1:00 PM EDT",
          duration: "1 hour",
          track: "Workshop",
          room: "Grand Ballroom 1",
          type: "keynote",
          description: "Archive talk.",
          tags: ["archive"],
          slideCount: 0,
        },
      ],
    });

    const inventedEvent = writes.find(
      (w) => w.model === "event" && w.data.name === "All Things AI 2027"
    );
    const archiveEventWrite = writes.find(
      (w) => w.model === "event" && w.data.name === "All Things AI 2026"
    );
    expect(inventedEvent?.data.seedBatch).toBe(batch);
    expect(archiveEventWrite?.data.seedBatch).toBeNull();

    const inventedSessions = writes.filter(
      (w) => w.model === "session" && w.data.eventId === invented.id
    );
    expect(inventedSessions.length).toBeGreaterThan(0);
    expect(inventedSessions.every((w) => w.data.seedBatch === batch)).toBe(true);

    const archiveSessions = writes.filter(
      (w) => w.model === "session" && w.data.eventId === archive.archiveEvent.id
    );
    expect(archiveSessions.length).toBeGreaterThan(0);
    expect(archiveSessions.every((w) => w.data.seedBatch === null)).toBe(true);
    expect(
      archiveSessions.every(
        (w) =>
          typeof w.data.speakerName === "string" && w.data.speakerName.length > 0
      )
    ).toBe(true);

    expect(writes.some((w) => w.model === "sessionSpeaker")).toBe(false);
  });
});

const LIST_BATCH = "seed-demo:20260819T170532Z:a3f9c1d2";

type FindManyArgs = {
  where?: Record<string, unknown>;
  select?: Record<string, unknown>;
};

type MockListDb = ListSeededDb & {
  findManyCalls: Array<{ model: string; args: FindManyArgs }>;
};

function applySeedBatchWhere<T extends { seedBatch: string | null }>(
  records: T[],
  where: Record<string, unknown> | undefined
): T[] {
  if (!where) return records;
  const seedBatch = where.seedBatch;
  if (seedBatch === null) {
    return records.filter((row) => row.seedBatch == null);
  }
  if (typeof seedBatch === "string") {
    return records.filter((row) => row.seedBatch === seedBatch);
  }
  if (
    seedBatch &&
    typeof seedBatch === "object" &&
    "not" in seedBatch &&
    (seedBatch as { not: unknown }).not === null
  ) {
    return records.filter((row) => row.seedBatch != null);
  }
  return records;
}

function sponsorEventSlugFromSomeFilter(
  where: Record<string, unknown> | undefined
): string | undefined {
  if (!where) return undefined;
  const events = where.events as
    | { some?: { event?: { slug?: unknown } } }
    | undefined;
  const slug = events?.some?.event?.slug;
  return typeof slug === "string" ? slug : undefined;
}

function applySponsorEventSlugWhere<T>(
  records: T[],
  where: Record<string, unknown> | undefined
): T[] {
  const slug = sponsorEventSlugFromSomeFilter(where);
  if (!slug) return records;
  return records.filter((row) => {
    const events = (row as { events?: Array<{ event: { slug: string } }> })
      .events;
    return (events ?? []).some((assoc) => assoc.event.slug === slug);
  });
}

function seedListWhereIsMarkedGuard(where: Record<string, unknown> | undefined): boolean {
  if (!where) return false;
  if (JSON.stringify(where).includes('"equals":null')) return false;
  const seedBatch = where.seedBatch;
  if (
    seedBatch &&
    typeof seedBatch === "object" &&
    "not" in seedBatch &&
    (seedBatch as { not: unknown }).not === null
  ) {
    return true;
  }
  if (typeof seedBatch === "string") {
    const not = where.NOT as { seedBatch?: unknown } | undefined;
    return not?.seedBatch === null;
  }
  return false;
}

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
}): MockListDb {
  const findManyCalls: MockListDb["findManyCalls"] = [];
  const capture =
    <T extends { seedBatch: string | null }>(model: string, records: T[]) =>
    async (args: unknown) => {
      const typed = (args ?? {}) as FindManyArgs;
      findManyCalls.push({ model, args: typed });
      return applySponsorEventSlugWhere(
        applySeedBatchWhere(records, typed.where),
        typed.where
      );
    };
  return {
    findManyCalls,
    event: {
      findUnique: async () => ({ id: "evt_1", slug: "all-things-ai-2027" }),
      findMany: capture("event", rows?.events ?? []),
    },
    session: { findMany: capture("session", rows?.sessions ?? []) },
    sessionSpeaker: { findMany: capture("sessionSpeaker", rows?.speakers ?? []) },
    ticketType: { findMany: capture("ticketType", rows?.tickets ?? []) },
    sponsor: { findMany: capture("sponsor", rows?.sponsors ?? []) },
    faqItem: { findMany: capture("faqItem", rows?.faqs ?? []) },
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
    expect(db.findManyCalls.length).toBeGreaterThan(0);
    for (const call of db.findManyCalls) {
      expect(seedListWhereIsMarkedGuard(call.args.where)).toBe(true);
      expect(call.args.where?.seedBatch).toBe(LIST_BATCH);
      expect(call.args.where?.NOT).toEqual({ seedBatch: null });
      expect(JSON.stringify(call.args.where)).not.toMatch(/"equals":null/);
    }
  });

  it("list-without-batch findMany where is seedBatch not-null, never equals null", async () => {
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
    });
    expect(rows.map((r) => r.id)).toEqual(["ses_seed"]);
    expect(db.findManyCalls.length).toBeGreaterThan(0);
    for (const call of db.findManyCalls) {
      expect(call.args.where?.seedBatch).toEqual({ not: null });
      expect(seedListWhereIsMarkedGuard(call.args.where)).toBe(true);
      expect(JSON.stringify(call.args.where)).not.toMatch(/"equals":null/);
    }
  });

  it("labels a multi-event sponsor under the requested event slug", async () => {
    const db = mockListDb({
      sponsors: [
        {
          id: "sp_multi",
          companyName: "Acme Demo Sponsors",
          seedBatch: LIST_BATCH,
          events: [
            { event: { slug: "other-event" } },
            { event: { slug: "all-things-ai-2027" } },
          ],
        },
      ],
    });
    const rows = await collectSeededRows(db, {
      eventId: "evt_1",
      eventSlug: "all-things-ai-2027",
      batchId: LIST_BATCH,
    });
    const sponsor = rows.find((r) => r.model === "Sponsor");
    expect(sponsor?.label).toBe("Acme Demo Sponsors");
    expect(sponsor?.eventSlug).toBe("all-things-ai-2027");
    const listing = formatSeededListing(rows).join("\n");
    expect(listing).toContain("Acme Demo Sponsors @ all-things-ai-2027");
    expect(listing).not.toContain("other-event");
    const sponsorCall = db.findManyCalls.find((c) => c.model === "sponsor");
    expect(sponsorCall?.args.where).toMatchObject({
      events: { some: { event: { slug: "all-things-ai-2027" } } },
    });
    expect(sponsorCall?.args.select).toMatchObject({
      events: { where: { event: { slug: "all-things-ai-2027" } } },
    });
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

  it("counts an unmarked sponsor linked to two events only for the requested slug", async () => {
    const db = mockListDb({
      sponsors: [
        {
          id: "sp_multi",
          companyName: "Acme Demo Sponsors",
          seedBatch: null,
          events: [
            { event: { slug: "other-event" } },
            { event: { slug: "all-things-ai-2027" } },
          ],
        },
        {
          id: "sp_other",
          companyName: "Other Event Only",
          seedBatch: null,
          events: [{ event: { slug: "other-event" } }],
        },
      ],
    });
    const counts = await collectUnmarkedCounts(db, {
      eventId: "evt_1",
      eventSlug: "all-things-ai-2027",
    });
    expect(counts.find((c) => c.model === "Sponsor")?.count).toBe(1);
    const sponsorCall = db.findManyCalls.find((c) => c.model === "sponsor");
    expect(sponsorCall?.args.where).toMatchObject({
      seedBatch: null,
      events: { some: { event: { slug: "all-things-ai-2027" } } },
    });
  });
});
