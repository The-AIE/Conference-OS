/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ERROR_CODES } from "@/lib/errors";
import { isDriverSerializationConflict, retrySerializationConflict } from "@/lib/serializable-retry-policy";

/** Server-action representation of the existing retryable HTTP conflict. */
export const SERIALIZABLE_CONFLICT = {
  error: ERROR_CODES.ERR_API_006.message,
  code: ERROR_CODES.ERR_API_006.code,
  status: ERROR_CODES.ERR_API_006.httpStatus,
} as const;

/** Opt-in, privacy-safe proof that the retry runner exhausted its attempt budget. */
export class SerializableConflictError extends Error {
  readonly result = {
    ok: false,
    code: SERIALIZABLE_CONFLICT.code,
    status: SERIALIZABLE_CONFLICT.status,
    message: SERIALIZABLE_CONFLICT.error,
  } as const;
  readonly code = SERIALIZABLE_CONFLICT.code;
  readonly status = SERIALIZABLE_CONFLICT.status;
  constructor() { super(SERIALIZABLE_CONFLICT.error); }
}

/**
 * Pass optional maxWait and timeout overrides to Prisma transactions while preserving Prisma
 * defaults when either is omitted.
 */
export type SerializableRetryOptions = {
  /** Preserve legacy error identity unless a client boundary needs typed exhaustion. */
  exhaustion?: "typed";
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
  try {
    return await retrySerializationConflict(() => prisma.$transaction(fn, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
      ...(options?.maxWait !== undefined ? { maxWait: options.maxWait } : {}),
    }), error => isPrismaSerializationConflict(error, options?.classifier), options?.attempts);
  } catch (error) {
    if (options?.exhaustion === "typed" && isPrismaSerializationConflict(error, options.classifier)) {
      throw new SerializableConflictError();
    }
    throw error;
  }
}

/** Strict by default; driver mode recognizes bounded PostgreSQL/Prisma adapter cause chains. */
export function isPrismaSerializationConflict(
  error: unknown,
  classifier: "prisma" | "driver" = "prisma",
): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return true;
  if (classifier === "prisma") return false;
  return isDriverSerializationConflict(error);
}
