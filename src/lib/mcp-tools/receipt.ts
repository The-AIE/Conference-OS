/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { validateWriteBusiness, type AuditedWriteResult, type ChangedRow, type PersistedAudit } from "../services/audited-write";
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
  validateWriteBusiness(businessResult);
  return new CommittedWrite(businessResult, audit, changed, warnings);
}

/** A committed business write remains successful even if its audit outcome was not returned. */
export function committedWithoutReceipt<T>(businessResult: T, warnings: readonly PostCommitWarning[] = []) {
  validateWriteBusiness(businessResult);
  return new CommittedWrite(businessResult, undefined, [], [...warnings, "RECEIPT_UNAVAILABLE"]);
}
/** Only the transaction's explicit mutation flag decides receipt eligibility. */
export function presentAuditedWrite<T>(result: AuditedWriteResult<T>, columns: readonly string[], warnings: readonly PostCommitWarning[] = []) {
  if (!result.mutated) return result.business;
  try {
    if (result.outcome) return committedWrite(result.business, result.outcome.audit, receiptChanges(result.outcome.changed, columns), warnings);
  } catch {
    // The transaction returned successfully; optional receipt shaping cannot invite a retry.
  }
  return committedWithoutReceipt(result.business, warnings);
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
function compareReceiptRows(a: ReceiptChange, b: ReceiptChange): number {
  return compareCodeUnits(a.entityType, b.entityType) || compareCodeUnits(a.entityId, b.entityId);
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
  const business = value.businessResult;
  // Retain fail-closed collision protection for direct carrier callers, too.
  validateWriteBusiness(business);
  const plain = business !== null && typeof business === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(business));
  const payload = plain ? { ...business } : { result: business };
  const warnings = new Set(value.warnings);
  let metadata = {};
  try {
    if (value.audit) {
      if (typeof value.audit.id !== "string" || !value.audit.id || !(value.audit.createdAt instanceof Date)) throw new Error("Invalid audit outcome");
      const rows = new Map<string, ReceiptChange>();
      for (const row of value.changed) {
        const key = JSON.stringify([row.entityType, row.entityId]);
        // Union is commutative; empty deletion/touch markers cannot erase known writes.
        rows.set(key, { ...row, fields: [...(rows.get(key)?.fields ?? []), ...row.fields] });
      }
      metadata = { receipt: {
        auditId: value.audit.id, tool, at: value.audit.createdAt.toISOString(),
        changed: [...rows.values()].map(row => ({ ...row, fields: [...new Set(row.fields)].sort() })).sort(compareReceiptRows),
      } };
      JSON.stringify(metadata);
    } else warnings.add("RECEIPT_UNAVAILABLE");
  } catch {
    // Business and audit are durable. Discard all receipt data and all exception details.
    metadata = {};
    warnings.add("RECEIPT_UNAVAILABLE");
  }
  return { ...payload, ...metadata, ...(warnings.size ? { postCommitWarnings: [...warnings] } : {}) };
}
