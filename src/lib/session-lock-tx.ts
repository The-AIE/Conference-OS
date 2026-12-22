/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';

/** Interactive-transaction budget for bulk publish. Above Prisma's 5s default
 * so a schedule-sized batch can finish the ordered Session lock. A refusal
 * still publishes none of the batch. Do not lower this timeout. */
export const BULK_PUBLISH_TX = { maxWait: 15_000, timeout: 60_000 } as const;

/** Total retry budget for every other production transaction that takes that
 * Session row lock. Strictly above the bulk hold, so a decline, speaker link,
 * or single publish still runs after publish-all releases the row. This budget
 * is not a Prisma interactive timeout: the connection is not held for it. */
export const SESSION_LOCK_WAITER_TX = {
  maxWait: 15_000,
  timeout: BULK_PUBLISH_TX.timeout + 30_000,
} as const;

/** One lock attempt. The interactive timeout is under the 5s pool checkout,
 * so a blocked attempt returns the only pooled connection before another
 * request fails to check one out. maxWait stays above that checkout so a
 * busy pool reports its own timeout and the retry loop can continue. */
export const SESSION_LOCK_ATTEMPT_TX = { maxWait: 15_000, timeout: 2_500 } as const;

/** PostgreSQL lock_timeout for one attempt. Below the attempt timeout, so the
 * database ends a blocked FOR UPDATE and the transaction can release the
 * connection before Prisma cancels it. */
export const SESSION_LOCK_ATTEMPT_LOCK_TIMEOUT_MS = 1_000;

const LOCK_TIMEOUT = `${SESSION_LOCK_ATTEMPT_LOCK_TIMEOUT_MS}ms`;
const BETWEEN_ATTEMPTS_MS = 25;

/**
 * Run a Session-lock transaction without pinning the pool for the whole wait.
 * A blocked attempt ends within the lock timeout and the connection returns
 * to the pool before the next try. The attempt that acquires the lock keeps
 * it through the callback's recheck and write.
 */
export async function runSessionLockWaiter<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const deadline = Date.now() + SESSION_LOCK_WAITER_TX.timeout;
  let attemptError: unknown;
  while (Date.now() < deadline) {
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`;
        return await fn(tx);
      }, SESSION_LOCK_ATTEMPT_TX);
    } catch (error) {
      if (!isRetryableSessionLockWait(error)) throw error;
      attemptError = error;
      if (Date.now() >= deadline) throw error;
      await pauseBetweenLockAttempts();
    }
  }
  throw attemptError instanceof Error
    ? attemptError
    : new Error('Session lock wait ended before the row lock was acquired.');
}

function pauseBetweenLockAttempts(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, BETWEEN_ATTEMPTS_MS);
  });
}

function isRetryableSessionLockWait(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 8 && isObject(current) && !seen.has(current); depth += 1) {
    seen.add(current);
    const candidate = current as {
      code?: unknown;
      originalCode?: unknown;
      meta?: { code?: unknown };
      message?: unknown;
      cause?: unknown;
    };
    if (
      candidate.code === '55P03' ||
      candidate.originalCode === '55P03' ||
      candidate.meta?.code === '55P03'
    ) {
      return true;
    }
    if (candidate.code === 'P2024' || candidate.code === 'P2028') return true;
    if (typeof candidate.message === 'string' && retryableLockWaitMessage(candidate.message)) return true;
    current = candidate.cause;
  }
  return false;
}

function retryableLockWaitMessage(message: string): boolean {
  return message.includes('timeout exceeded when trying to connect')
    || message.includes('Unable to start a transaction in the given time.')
    || message.includes('canceling statement due to lock timeout');
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}
