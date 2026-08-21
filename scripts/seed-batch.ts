/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Row-level seed provenance (#1364).
 *
 * `seedBatch` is a nullable String on Event, Session, SessionSpeaker,
 * TicketType, Sponsor, and FaqItem. Null means unmarked — provenance
 * unknown — NOT "real". A non-null value names the seed/fixture batch that
 * created the row, and is set only by seed scripts — never by a live
 * organizer/attendee write path. Only non-null rows are listed as seeded.
 * Event-level seed purge is follow-up #1454; this module mints and
 * validates batch ids only.
 *
 * Batch-id format:
 *   <script-id>:<YYYYMMDDTHHMMSSZ>:<8-hex>
 *
 * Example: seed-demo:20260819T170532Z:a3f9c1d2
 *
 * - script-id is the seeder basename without .ts (stable prefix to list by)
 * - UTC timestamp tells two runs apart at human scale
 * - 8 hex entropy distinguishes two runs that share a second
 */

import { randomBytes } from "node:crypto";

export const SEED_BATCH_MODELS = [
  "Event",
  "Session",
  "SessionSpeaker",
  "TicketType",
  "Sponsor",
  "FaqItem",
] as const;

/** Printed whenever a null/empty seedBatch is described to an operator. */
export const UNMARKED_PROVENANCE = "unmarked — provenance unknown";

export function describeSeedBatch(
  value: string | null | undefined
): string {
  if (typeof value === "string" && value.trim() !== "") return value;
  return UNMARKED_PROVENANCE;
}

const SCRIPT_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const ENTROPY_RE = /^[0-9a-f]{8}$/;
export const SEED_BATCH_ID_RE =
  /^[a-z0-9][a-z0-9-]*:\d{8}T\d{6}Z:[0-9a-f]{8}$/;

export function isSeedBatchId(value: string | null | undefined): boolean {
  return typeof value === "string" && SEED_BATCH_ID_RE.test(value);
}

export function makeSeedBatch(
  scriptId: string,
  now: Date = new Date(),
  entropy: string = randomBytes(4).toString("hex")
): string {
  const id = scriptId.trim();
  if (!SCRIPT_ID_RE.test(id)) {
    throw new Error(`invalid seed script id: ${JSON.stringify(scriptId)}`);
  }
  if (!ENTROPY_RE.test(entropy)) {
    throw new Error(`invalid seed batch entropy: ${JSON.stringify(entropy)}`);
  }
  const ts = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const batchId = `${id}:${ts}:${entropy}`;
  // Stamping path: only a canonical id may be written to seedBatch.
  if (!isSeedBatchId(batchId)) {
    throw new Error(`invalid seed batch id: ${JSON.stringify(batchId)}`);
  }
  return batchId;
}

/** True only when the caller passed `--apply`. Absence means dry-run. */
export function isApplyRequested(argv: readonly string[]): boolean {
  return argv.includes("--apply");
}

export function argvFlagValue(
  argv: readonly string[],
  flag: string
): string | undefined {
  const eqPrefix = `${flag}=`;
  const eq = argv.find((a) => a.startsWith(eqPrefix));
  if (eq) return eq.slice(eqPrefix.length);
  const idx = argv.indexOf(flag);
  const next = idx >= 0 ? argv[idx + 1] : undefined;
  if (next && !next.startsWith("-")) return next;
  return undefined;
}

/**
 * Prisma where-clause that selects rows of exactly one seed batch.
 *
 * A string equality never matches SQL NULL, so this cannot select an
 * unmarked (null) row. The extra `NOT: { seedBatch: null }` is
 * belt-and-braces against a future client that treated omitted/null
 * equality as "is null". Null is not "real" and is never listed as seeded.
 */
export function seedBatchEqualsWhere(batchId: string): {
  seedBatch: string;
  NOT: { seedBatch: null };
} {
  if (typeof batchId !== "string" || batchId.trim() === "") {
    throw new Error(
      "seedBatch id is required — refusing a match that could include null"
    );
  }
  if (!isSeedBatchId(batchId)) {
    throw new Error(`invalid seed batch id: ${JSON.stringify(batchId)}`);
  }
  return {
    seedBatch: batchId,
    NOT: { seedBatch: null },
  };
}

/** List filter: one batch, or every non-null seedBatch. Never null. */
export function seedBatchListWhere(batchId: string | undefined):
  | { seedBatch: string; NOT: { seedBatch: null } }
  | { seedBatch: { not: null } } {
  if (batchId !== undefined) return seedBatchEqualsWhere(batchId);
  return { seedBatch: { not: null } };
}
