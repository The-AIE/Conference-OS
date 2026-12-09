/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { Prisma } from "@prisma/client";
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
  /** Existing contended paths retain their bounded attempt budgets. */
  attempts?: 3 | 4 | 5;
  /** Driver conflicts are opt-in for inventory and public session signup. */
  classifier?: "prisma" | "driver";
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
 * Run transaction-local work at Serializable isolation. External effects belong after this promise
 * resolves. Defaults to three attempts; inventory and public signup retain four/five respectively.
 */
export async function withSerializableRetry<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: SerializableRetryOptions,
): Promise<T> {
  return retrySerializableTransaction(() => prisma.$transaction(fn, {
    isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    ...(options?.maxWait !== undefined ? { maxWait: options.maxWait } : {}),
  }), options);
}

/** Shared bounded runner for whole transaction attempts, including explicitly scoped inventory clients. */
export async function retrySerializableTransaction<T>(
  transaction: () => Promise<T>,
  options?: Pick<SerializableRetryOptions, "attempts" | "classifier">,
): Promise<T> {
  const attempts = options?.attempts ?? 3;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await transaction();
    } catch (error) {
      if (!isPrismaSerializationConflict(error, options?.classifier) || attempt === attempts) throw error;
      const jitter = Math.floor(Math.random() * 26);
      const boundedJitter = Number.isFinite(jitter) ? Math.max(0, Math.min(25, jitter)) : 0;
      await new Promise<void>((resolve) => setTimeout(resolve, 25 * attempt + boundedJitter));
    }
  }
  throw new Error("withSerializableRetry: unreachable");
}

/** Strict by default; driver mode recognizes bounded PostgreSQL/Prisma adapter cause chains. */
export function isPrismaSerializationConflict(
  error: unknown,
  classifier: "prisma" | "driver" = "prisma",
): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return true;
  if (classifier === "prisma") return false;
  const seen = new Set<unknown>();
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object" && !seen.has(current); depth++) {
    seen.add(current);
    const candidate = current as { code?: unknown; kind?: unknown; name?: unknown; message?: unknown; cause?: unknown };
    if (candidate.code === "P2034" || candidate.code === "40001" || candidate.code === "40P01" ||
        candidate.kind === "TransactionWriteConflict" ||
        (candidate.name === "DriverAdapterError" && candidate.message === "TransactionWriteConflict")) return true;
    if (typeof candidate.message === "string" &&
        (candidate.message.includes("could not serialize access") ||
         candidate.message === "Transaction failed due to a write conflict or a deadlock. Please retry your transaction")) return true;
    current = candidate.cause;
  }
  return false;
}
