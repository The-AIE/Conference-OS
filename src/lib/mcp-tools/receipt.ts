/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ChangedRow, PersistedAudit } from "../services/audited-write";
export type { PersistedAudit } from "../services/audited-write";
export type ReceiptChange = { entityType: string; entityId: string; fields: readonly string[] };
export type PostCommitWarning = "CACHE_INVALIDATION_FAILED" | "RECEIPT_UNAVAILABLE";

/** Only writers construct this carrier, after all required mutations and audits have committed. */
class CommittedWrite<T> {
  constructor(
    readonly businessResult: T,
    readonly audit: PersistedAudit | undefined,
    readonly changed: readonly ReceiptChange[],
    readonly warnings: readonly PostCommitWarning[],
  ) {}
  toJSON(): never { throw new Error("Internal MCP write carrier"); }
}

export function committedWrite<T>(businessResult: T, audit: PersistedAudit, changed: readonly ReceiptChange[], warnings: readonly PostCommitWarning[] = []) {
  return new CommittedWrite(businessResult, audit, changed, warnings);
}

/** A committed business write remains successful even if its audit outcome was not returned. */
export function committedWithoutReceipt<T>(businessResult: T, warnings: readonly PostCommitWarning[] = []) {
  return new CommittedWrite(businessResult, undefined, [], [...warnings, "RECEIPT_UNAVAILABLE"]);
}
/** The allowlist names persisted columns; null is a write, undefined is not, JSON is one column. */
export function writtenColumns(data: object, allowlist: readonly string[]): string[] {
  return [...new Set(allowlist)].filter(field => Object.hasOwn(data, field) && (data as Record<string, unknown>)[field] !== undefined).sort();
}

/** Present only tool-allowlisted columns, never changed values. Null data marks a deletion. */
export function receiptChanges(rows: readonly ChangedRow[], columns: readonly string[]): ReceiptChange[] {
  return rows.map(({ entityType, entityId, data }) => ({ entityType, entityId, fields: data === null ? [] : writtenColumns(data, columns) }));
}
export function serializeWriteResult(value: unknown, tool: string): unknown {
  if (!(value instanceof CommittedWrite)) return value;
  const rows = new Map<string, ReceiptChange>();
  for (const row of value.changed) {
    const key = JSON.stringify([row.entityType, row.entityId]);
    // Union is commutative: an empty deletion/touch marker cannot erase known writes.
    // A row seen only with empty markers remains present with fields: [].
    rows.set(key, { ...row, fields: [...(rows.get(key)?.fields ?? []), ...row.fields] });
  }
  const metadata = value.audit ? { receipt: {
    auditId: value.audit.id, tool, at: value.audit.createdAt.toISOString(),
    changed: [...rows.values()].map(row => ({ ...row, fields: [...new Set(row.fields)].sort() }))
      .sort((a, b) => a.entityType < b.entityType ? -1 : a.entityType > b.entityType ? 1 : a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0),
  } } : {};
  const warnings = value.warnings.length ? { postCommitWarnings: [...new Set(value.warnings)] } : {};
  const business = value.businessResult;
  const plain = business !== null && typeof business === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(business));
  if (!plain) return { result: business, ...metadata, ...warnings };
  if (Object.hasOwn(business, "receipt") || Object.hasOwn(business, "postCommitWarnings")) {
    throw new Error("Reserved MCP write metadata key");
  }
  return { ...business, ...metadata, ...warnings };
}
