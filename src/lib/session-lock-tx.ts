/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Interactive-transaction budget for bulk publish. Above Prisma's 5s default
 * so a schedule-sized batch can finish the ordered Session lock. A refusal
 * still publishes none of the batch. Do not lower this timeout. */
export const BULK_PUBLISH_TX = { maxWait: 15_000, timeout: 60_000 } as const;

/** Budget for every other production transaction that takes that Session row
 * lock. Prisma counts the lock wait against timeout, so this stays strictly
 * above the bulk hold and still leaves time to finish or refuse. */
export const SESSION_LOCK_WAITER_TX = {
  maxWait: 15_000,
  timeout: BULK_PUBLISH_TX.timeout + 30_000,
} as const;
