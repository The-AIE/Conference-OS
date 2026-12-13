/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { validateWriteBusiness, type AuditedWriteResult, type ChangedRow, type PersistedAudit } from "../services/audited-write";
export type { PersistedAudit } from "../services/audited-write";
export type ReceiptChange = { entityType: string; entityId: string; fields: readonly string[] };
export type PostCommitWarning = "CACHE_INVALIDATION_FAILED" | "RECEIPT_UNAVAILABLE";

/** Only writers construct this carrier, after all required mutations and audits have committed. */
const committed = new WeakMap<object, { businessResult: unknown; outcome: () => { audit: PersistedAudit; changed: readonly ReceiptChange[] } | undefined; warnings: readonly PostCommitWarning[] }>();
class CommittedWrite {
  constructor(
    businessResult: unknown,
    outcome: () => { audit: PersistedAudit; changed: readonly ReceiptChange[] } | undefined,
    warnings: readonly PostCommitWarning[],
  ) { committed.set(this, { businessResult: Object.freeze(businessResult), outcome, warnings }); Object.freeze(this); }
  get businessResult() { return committed.get(this)!.businessResult; }
  toJSON(): never { throw new Error("Internal MCP write carrier"); }
}
function directBusiness<T>(business: T) {
  const snapshot = validateWriteBusiness(business);
  const plain = business !== null && typeof business === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(business));
  return plain ? snapshot : { result: snapshot };
}

export function committedWrite<T>(businessResult: T, audit: PersistedAudit, changed: readonly ReceiptChange[], warnings: readonly PostCommitWarning[] = []) {
  return new CommittedWrite(directBusiness(businessResult), () => ({ audit, changed }), [...warnings]);
}

/** A committed business write remains successful even if its audit outcome was not returned. */
export function committedWithoutReceipt<T>(businessResult: T, warnings: readonly PostCommitWarning[] = []) {
  return new CommittedWrite(directBusiness(businessResult), () => undefined, [...warnings]);
}
/** Only the transaction's explicit mutation flag decides receipt eligibility. */
export function presentAuditedWrite<T>(result: AuditedWriteResult<T>, columns: readonly string[], warnings: readonly PostCommitWarning[] = []) {
  const value = result.business;
  const plain = value !== null && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value));
  const business = plain ? value : { result: value };
  if (!result.mutated) return business;
  return new CommittedWrite(business, () => result.outcome && {
    audit: result.outcome.audit, changed: receiptChanges(result.outcome.changed, columns),
  }, [...warnings]);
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
  const write = value !== null && typeof value === "object" ? committed.get(value) : undefined;
  if (!write) return value;
  const business = write.businessResult;
  const plain = business !== null && typeof business === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(business));
  const payload = plain ? { ...business } : { result: business };
  const warnings = new Set(write.warnings);
  let metadata = {};
  try {
    const outcome = write.outcome();
    if (outcome) {
      const { audit, changed } = outcome;
      const { id, createdAt } = audit;
      if (typeof id !== "string" || !id || !(createdAt instanceof Date)) throw new Error("Invalid audit outcome");
      const at = createdAt.toISOString();
      if (typeof at !== "string" || new Date(at).toISOString() !== at) throw new Error("Invalid audit timestamp");
      const rows = new Map<string, ReceiptChange>();
      for (const row of changed) {
        const { entityType, entityId } = row;
        const fields = [...row.fields];
        if (typeof entityType !== "string" || typeof entityId !== "string" || fields.some(field => typeof field !== "string")) throw new Error("Invalid changed row");
        const key = JSON.stringify([entityType, entityId]);
        // Union is commutative; empty deletion/touch markers cannot erase known writes.
        rows.set(key, { entityType, entityId, fields: [...(rows.get(key)?.fields ?? []), ...fields] });
      }
      metadata = { receipt: {
        auditId: id, tool, at,
        changed: [...rows.values()].map(row => ({ ...row, fields: [...new Set(row.fields)].sort() })).sort(compareReceiptRows),
      } };
    }
  } catch {
    // Business and audit are durable. Discard all receipt data and all exception details.
    metadata = {};
  }
  if (!Object.hasOwn(metadata, "receipt")) warnings.add("RECEIPT_UNAVAILABLE");
  return { ...payload, ...metadata, ...(warnings.size ? { postCommitWarnings: [...warnings] } : {}) };
}
