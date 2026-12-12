/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export type PersistedAudit = { id: string; createdAt: Date };
export type ReceiptChange = { entityType: string; entityId: string; fields: readonly string[] };
export type PostCommitWarning = "CACHE_INVALIDATION_FAILED";

/** Only writers construct this carrier, after all required mutations and audits have committed. */
class CommittedWrite<T> {
  constructor(
    readonly businessResult: T,
    readonly audit: PersistedAudit,
    readonly changed: readonly ReceiptChange[],
    readonly warnings: readonly PostCommitWarning[],
  ) {}
  toJSON(): never { throw new Error("Internal MCP write carrier"); }
}

export function committedWrite<T>(businessResult: T, audit: PersistedAudit, changed: readonly ReceiptChange[], warnings: readonly PostCommitWarning[] = []) {
  return new CommittedWrite(businessResult, audit, changed, warnings);
}

/** The allowlist names persisted columns; null is a write, undefined is not, JSON is one column. */
export function writtenColumns(data: object, allowlist: readonly string[]): string[] {
  return [...new Set(allowlist)].filter(field => Object.hasOwn(data, field) && (data as Record<string, unknown>)[field] !== undefined).sort();
}

export function serializeWriteResult(value: unknown, tool: string): unknown {
  if (!(value instanceof CommittedWrite)) return value;
  const rows = new Map<string, ReceiptChange>();
  for (const row of value.changed) {
    const key = JSON.stringify([row.entityType, row.entityId]);
    rows.set(key, { ...row, fields: row.fields.length ? [...(rows.get(key)?.fields ?? []), ...row.fields] : [] });
  }
  const receipt = {
    auditId: value.audit.id, tool, at: value.audit.createdAt.toISOString(),
    changed: [...rows.values()].map(row => ({ ...row, fields: [...new Set(row.fields)].sort() }))
      .sort((a, b) => a.entityType < b.entityType ? -1 : a.entityType > b.entityType ? 1 : a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0),
  };
  const warnings = value.warnings.length ? { postCommitWarnings: [...new Set(value.warnings)] } : {};
  const business = value.businessResult;
  const plain = business !== null && typeof business === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(business));
  if (!plain || Object.hasOwn(business, "postCommitWarnings") || (Object.hasOwn(business, "receipt") && Object.hasOwn(business, "handlerReceipt"))) {
    return { result: business, receipt, ...warnings };
  }
  const original = business as Record<string, unknown>;
  if (Object.hasOwn(original, "receipt")) {
    const { receipt: handlerReceipt, ...rest } = original;
    return { ...rest, handlerReceipt, receipt, ...warnings };
  }
  return { ...original, receipt, ...warnings };
}
