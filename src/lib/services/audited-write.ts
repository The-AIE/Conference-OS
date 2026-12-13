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
export type AuditedWriteResult<T> = { business: T; mutated: boolean; outcome?: AuditedChange };

/** Validate before the transaction resolves; malformed business responses must roll back. */
export function validateWriteBusiness<T>(business: T): T {
  if (business !== null && typeof business === "object" &&
      [Object.prototype, null].includes(Object.getPrototypeOf(business)) &&
      (Object.hasOwn(business, "receipt") || Object.hasOwn(business, "postCommitWarnings"))) {
    throw new Error("Reserved MCP write metadata key");
  }
  let snapshot: T;
  try {
    snapshot = JSON.parse(JSON.stringify(business)) as T;
    // Retain canonical Dates for legacy callers without changing custom JSON values.
    const date = business instanceof Date && typeof snapshot === "string" ? new Date(snapshot) : undefined;
    if (date && Number.isFinite(date.getTime()) && date.toISOString() === snapshot) snapshot = date as T;
  } catch { throw new Error("Invalid write business result"); }
  if (snapshot !== null && typeof snapshot === "object" &&
      (Object.hasOwn(snapshot, "receipt") || Object.hasOwn(snapshot, "postCommitWarnings"))) {
    throw new Error("Reserved MCP write metadata key");
  }
  function freeze(value: unknown): void {
    if (value !== null && typeof value === "object") {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
  }
  freeze(snapshot);
  return snapshot;
}
export function auditedWriteResult<T>(business: T, mutation?: { audit: PersistedAudit | void; changed: ChangedRow[] }): AuditedWriteResult<T> {
  business = validateWriteBusiness(business);
  const audit = mutation?.audit;
  return { business, mutated: mutation !== undefined, ...(audit ? { outcome: { audit: { id: audit.id, createdAt: audit.createdAt }, changed: mutation!.changed } } : {}) };
}
export class AuditWriteError extends Error {
  constructor() { super("Audit write failed"); }
}
/** Strip raw error text and causes before any caller can serialize or log an audit failure. */
export async function safeAuditWrite<T>(write: () => Promise<T>): Promise<T> {
  try { return await write(); } catch (error) {
    // Preserve both retry classifiers without retaining the original message, stack, meta or cause.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new Prisma.PrismaClientKnownRequestError("Audit write failed", { code: "P2034", clientVersion: Prisma.prismaVersion.client });
    }
    const safe = new AuditWriteError();
    if (isDriverSerializationConflict(error)) Object.assign(safe, { kind: "TransactionWriteConflict" });
    throw safe;
  }
}
