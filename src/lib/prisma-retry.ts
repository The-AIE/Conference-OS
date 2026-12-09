/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ERROR_CODES } from "@/lib/errors";

/** Server-action representation of the existing retryable HTTP conflict. */
export const SERIALIZABLE_CONFLICT = {
  error: ERROR_CODES.ERR_API_006.message,
  code: ERROR_CODES.ERR_API_006.code,
  status: ERROR_CODES.ERR_API_006.httpStatus,
} as const;

/**
 * Pass optional maxWait and timeout overrides to Prisma transactions while preserving Prisma
 * defaults when either is omitted.
 */
export type SerializableRetryOptions = {
  /** Injectable client for disposable databases and scoped service runners. */
  client?: Pick<PrismaClient, "$transaction">;
  sleep?: (milliseconds: number) => Promise<void>;
  /** Jitter in milliseconds; clamped to the inclusive range 0–25. */
  jitter?: () => number;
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
 * other callers. Callbacks must use only transaction-local database work; run external effects
 * after this promise resolves. Conflicts wait 25/50ms plus 0–25ms jitter before retrying.
 */
export async function withSerializableRetry<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: SerializableRetryOptions,
): Promise<T> {
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await (options?.client ?? prisma).$transaction(fn, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
        ...(options?.maxWait !== undefined ? { maxWait: options.maxWait } : {}),
      });
    } catch (error) {
      if (!isPrismaSerializationConflict(error) || attempt === MAX_ATTEMPTS) throw error;
      const jitter = options?.jitter?.() ?? Math.floor(Math.random() * 26);
      const boundedJitter = Number.isFinite(jitter) ? Math.max(0, Math.min(25, jitter)) : 0;
      const sleep = options?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
      await sleep(25 * attempt + boundedJitter);
    }
  }
  throw new Error("withSerializableRetry: unreachable");
}

/** Only Prisma's transaction write-conflict error is safe to retry here. */
export function isPrismaSerializationConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
}
