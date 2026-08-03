/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

/**
 * Optional per-call overrides for the transaction's timeout knobs. Passed
 * straight through to `prisma.$transaction`'s options — omit either (or
 * both) to keep Prisma's own defaults (5000ms `timeout`, 2000ms `maxWait`),
 * exactly the behavior every EXISTING caller relied on before this option
 * existed (#972 round 10 review, HIGH finding).
 */
export type SerializableRetryOptions = {
  /**
   * Max time (ms) the interactive transaction callback is allowed to run
   * before Prisma aborts it. Prisma's own default is 5000ms.
   */
  timeout?: number;
  /**
   * Max time (ms) the transaction may wait to acquire a connection from the
   * pool before starting. Prisma's own default is 2000ms.
   */
  maxWait?: number;
};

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
 *
 * **`options` (#972 round 10 review, HIGH finding):** Prisma's interactive-
 * transaction default `timeout` is 5000ms. `deleteEvent`
 * (src/app/(admin)/organizer/events/[slug]/settings/actions.ts) wraps an
 * attachment-key scan PLUS the event's full cascade delete (projects, tasks,
 * notes, attachments, and everything else `onDelete: Cascade` reaches) in
 * this same SERIALIZABLE transaction — a sufficiently populated event can
 * take longer than 5s to cascade, which made the transaction always time
 * out and roll back, i.e. that event became permanently undeletable (a real
 * availability regression from the round-3 fix that added this wrapping).
 * `options` is opt-in and additive: every existing call site that does not
 * pass it keeps behaving exactly as before (Prisma's own 5000ms/2000ms
 * defaults), so this closes the `deleteEvent` gap without touching any of
 * the other read-modify-write callers' timing.
 */
export async function withSerializableRetry<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: SerializableRetryOptions,
): Promise<T> {
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await prisma.$transaction(fn, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
        ...(options?.maxWait !== undefined ? { maxWait: options.maxWait } : {}),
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
