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
  describeSeedBatch,
  isSeedBatchId,
  makeSeedBatch,
  SEED_BATCH_ID_RE,
  SEED_BATCH_MODELS,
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

  it(`describeSeedBatch names null as ${UNMARKED_PROVENANCE}, not real`, () => {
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
