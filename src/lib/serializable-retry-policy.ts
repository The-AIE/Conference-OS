/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/** Shared bounded runner for whole transaction attempts, including explicitly scoped inventory clients. */
export async function retrySerializationConflict<T>(
  transaction: () => Promise<T>,
  isConflict: (error: unknown) => boolean,
  attempts: 3 | 4 | 5 = 3,
): Promise<T> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await transaction();
    } catch (error) {
      if (!isConflict(error) || attempt === attempts) throw error;
      const jitter = Math.floor(Math.random() * 26);
      const boundedJitter = Number.isFinite(jitter) ? Math.max(0, Math.min(25, jitter)) : 0;
      await new Promise<void>((resolve) => setTimeout(resolve, 25 * attempt + boundedJitter));
    }
  }
  throw new Error("withSerializableRetry: unreachable");
}

/** Recognize bounded PostgreSQL/Prisma adapter cause chains without importing a database client. */
export function isDriverSerializationConflict(error: unknown): boolean {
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
