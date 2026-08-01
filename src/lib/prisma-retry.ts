/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

/**
 * Run `fn` inside a SERIALIZABLE Postgres transaction, retrying (up to 2
 * additional attempts, 3 total) on a detected write-conflict/
 * serialization failure (Postgres SQLSTATE 40001, surfaced by Prisma as
 * error code P2034) rather than silently losing an update.
 *
 * Extracted for the small number of read-modify-write call sites that
 * merge into a JSON column two different features write to — e.g.
 * `EventIntegration.config`, where the generic per-event integration
 * config form (src/app/.../integrations/actions.ts) and Beehiiv's
 * field-mapping editor (src/app/.../esp/actions.ts, #80) both read the
 * existing value, merge in their own change, and write it back. Without
 * this, two concurrent saves against the SAME row could each read the old
 * value and one write would silently discard the other's newer data
 * (#80 code review, "lost update" finding). Not needed for a plain
 * single-statement write — only for this specific read-then-merge-then-
 * write shape.
 */
export async function withSerializableRetry<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await prisma.$transaction(fn, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      const isConflict =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2034";
      if (!isConflict || attempt === MAX_ATTEMPTS) throw error;
    }
  }
  throw new Error("withSerializableRetry: unreachable");
}
