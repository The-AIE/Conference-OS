/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

/**
 * Pass optional maxWait and timeout overrides to Prisma transactions while preserving Prisma
 * defaults when either is omitted.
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
 * Run read-modify-write work in a Serializable transaction with up to two retries on Prisma P2034
 * conflicts so concurrent JSON merges cannot silently lose updates. Allow explicit maxWait and
 * timeout overrides for long cascades such as event deletion while preserving Prisma defaults for
 * other callers.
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
