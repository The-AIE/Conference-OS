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

/** Ceiling for one blocked attempt. Stays under the 5s pool checkout. A
 * blocked start does not use this as the write budget: lock_timeout is under
 * this timeout and returns the connection. maxWait stays above that checkout
 * so a busy pool reports its own timeout and the retry loop can continue.
 * Do not raise this timeout. */
export const SESSION_LOCK_ATTEMPT_TX = { maxWait: 15_000, timeout: 2_500 } as const;

/** Interactive budget for the transaction that runs the caller callback.
 * At least the bulk publish hold, so one lineup publish is not shorter than
 * the batch. A blocked start of this transaction still ends on lock_timeout
 * and releases the connection. It does not sit for this budget while waiting
 * for the row. */
export const SESSION_LOCK_ACQUIRED_TX = {
  maxWait: 15_000,
  timeout: BULK_PUBLISH_TX.timeout,
} as const;

/** PostgreSQL lock_timeout for one attempt. Below the attempt timeout, so the
 * database ends a blocked FOR UPDATE and the transaction can release the
 * connection before Prisma cancels it. */
export const SESSION_LOCK_ATTEMPT_LOCK_TIMEOUT_MS = 1_000;

const LOCK_TIMEOUT = `${SESSION_LOCK_ATTEMPT_LOCK_TIMEOUT_MS}ms`;
const BETWEEN_ATTEMPTS_MS = 25;

/**
 * Run a Session-lock transaction without pinning the pool for the whole wait.
 * A blocked attempt ends on lock_timeout and the connection returns to the
 * pool before the next try. The callback takes the Session lock and keeps it
 * through the recheck and the write in that same transaction. The transaction
 * uses the acquired-lock budget, which outlasts one blocked attempt. A P2028
 * after the callback has started is the write budget, not a lock wait, and
 * fails once.
 */
export async function runSessionLockWaiter<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (SESSION_LOCK_ACQUIRED_TX.timeout <= SESSION_LOCK_ATTEMPT_TX.timeout) {
    throw new Error('Acquired Session lock budget must outlast a blocked attempt.');
  }
  const deadline = Date.now() + SESSION_LOCK_WAITER_TX.timeout;
  let attemptError: unknown;
  while (Date.now() < deadline) {
    let callbackStarted = false;
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`;
        callbackStarted = true;
        return await fn(tx);
      }, SESSION_LOCK_ACQUIRED_TX);
    } catch (error) {
      if (!isRetryableSessionLockWait(error, callbackStarted)) throw error;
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

function isRetryableSessionLockWait(error: unknown, callbackStarted: boolean): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  let sawP2028 = false;
  let sawPoolWait = false;
  let sawLockTimeout = false;
  for (let depth = 0; depth < 8 && isObject(current) && !seen.has(current); depth += 1) {
    seen.add(current);
    const candidate = current as {
      code?: unknown;
      originalCode?: unknown;
      meta?: { code?: unknown };
      message?: unknown;
      cause?: unknown;
    };
    if (hasCode(candidate, '55P03')) return true;
    if (hasCode(candidate, 'P2028')) sawP2028 = true;
    if (hasCode(candidate, 'P2024')) sawPoolWait = true;
    if (typeof candidate.message === 'string') {
      if (candidate.message.includes('canceling statement due to lock timeout')) sawLockTimeout = true;
      if (
        candidate.message.includes('timeout exceeded when trying to connect')
        || candidate.message.includes('Unable to start a transaction in the given time.')
      ) {
        sawPoolWait = true;
      }
    }
    current = candidate.cause;
  }
  // P2028 after the callback has started is the write budget, not a lock wait.
  if (callbackStarted && sawP2028) return false;
  if (sawLockTimeout) return true;
  return !callbackStarted && (sawP2028 || sawPoolWait);
}

function hasCode(
  candidate: { code?: unknown; originalCode?: unknown; meta?: { code?: unknown } },
  code: string,
): boolean {
  return candidate.code === code || candidate.originalCode === code || candidate.meta?.code === code;
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}
