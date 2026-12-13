/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from "@prisma/client";
import { isDriverSerializationConflict } from "../serializable-retry-policy";

/** Transaction-local row changes; values stay inside services and their trusted callers. */
export type ChangedRow = { entityType: string; entityId: string; data: object | null };
export type PersistedAudit = { id: string; createdAt: Date };
export type AuditedChange = { audit: PersistedAudit; changed: ChangedRow[] };

/** Return this transaction-local value through the transaction promise, never through a capture callback. */
export type AuditedWriteResult<T> = { business: T; outcome?: AuditedChange };
export function auditedWriteResult<T>(business: T, audit?: PersistedAudit | void, changed: ChangedRow[] = []): AuditedWriteResult<T> {
  return { business, ...(audit ? { outcome: { audit: { id: audit.id, createdAt: audit.createdAt }, changed } } : {}) };
}
/** Strip raw error text and causes before any caller can serialize or log an audit failure. */
export async function safeAuditWrite<T>(write: () => Promise<T>): Promise<T> {
  try { return await write(); } catch (error) {
    // Preserve both retry classifiers without retaining the original message, stack, meta or cause.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new Prisma.PrismaClientKnownRequestError("Audit write failed", { code: "P2034", clientVersion: Prisma.prismaVersion.client });
    }
    const safe = new Error("Audit write failed");
    if (isDriverSerializationConflict(error)) Object.assign(safe, { kind: "TransactionWriteConflict" });
    throw safe;
  }
}
