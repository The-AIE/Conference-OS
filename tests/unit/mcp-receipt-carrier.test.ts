/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it } from "vitest";
import { committedWrite, committedWithoutReceipt, serializeWriteResult, writtenColumns, type PostCommitWarning } from "@/lib/mcp-tools/receipt";
import { presentAuditedWrite } from "@/lib/mcp-tools/receipt";
import { auditedWriteResult } from "@/lib/services/audited-write";

const audit = { id: "stored-audit", createdAt: new Date("2026-12-01T01:02:03.456Z") };
const receipt = { auditId: audit.id, tool: "fixture", at: audit.createdAt.toISOString(), changed: [] };

it("snapshots stateful business values once before commit and never traverses them during presentation", () => {
  let traversals = 0;
  const business = { id: "saved", nested: { toJSON() { if (++traversals > 1) throw new Error("private-provider-detail"); return { value: 1 }; } } };
  const write = auditedWriteResult(business, { audit, changed: [] });
  const carrier = presentAuditedWrite(write, []);
  expect(JSON.parse(JSON.stringify(serializeWriteResult(carrier, "fixture")))).toEqual({ id: "saved", nested: { value: 1 }, receipt });
  expect(traversals).toBe(1);
  expect(Object.isFrozen(carrier)).toBe(true);
});
it("isolates direct carrier business data and validates a large nested payload only once", () => {
  let reads = 0;
  const business = { id: "room", avEquipment: { get layouts() { reads++; return Array.from({ length: 100 }, () => ({ seats: Array(100).fill({ label: "seat" }) })); } } };
  const carrier = committedWrite(business, audit, []);
  business.id = "changed";
  const value = serializeWriteResult(carrier, "fixture");
  expect(JSON.parse(JSON.stringify(value))).toMatchObject({ id: "room", receipt });
  expect(reads).toBe(1);
});
it("keeps the normalized carrier payload immutable", () => {
  const carrier = committedWithoutReceipt(null);
  expect(Object.isFrozen(carrier.businessResult)).toBe(true);
  expect(serializeWriteResult(carrier, "fixture")).toEqual({ result: null, postCommitWarnings: ["RECEIPT_UNAVAILABLE"] });
});
it.each([null, { created: true }, "plain value"])("preserves a Date's one-time business serialization %j", expected => {
  let reads = 0;
  const business = Object.assign(new Date(), { toJSON() { if (++reads > 1) throw new Error("private-format-sentinel"); return expected; } });
  expect(JSON.parse(JSON.stringify(serializeWriteResult(committedWrite(business, audit, []), "fixture")))).toEqual({ result: expected, receipt });
  expect(reads).toBe(1);
});
it.each([null, 7, "value", ["array"], new (class { value = 1; })(), Object.assign(Object.create(null), { value: 2 }), { value: 3 }])("uses a stable business shape for mutated and unchanged outcomes %j", business => {
  const unchanged = serializeWriteResult(presentAuditedWrite(auditedWriteResult(business), []), "fixture");
  const changed = serializeWriteResult(presentAuditedWrite(auditedWriteResult(business, { audit, changed: [] }), []), "fixture") as Record<string, unknown>;
  const { receipt: actualReceipt, ...payload } = changed;
  expect(actualReceipt).toEqual(receipt);
  expect(JSON.parse(JSON.stringify(unchanged))).toEqual(JSON.parse(JSON.stringify(payload)));
});
it("rejects unserializable business and metadata collisions introduced by toJSON before construction", () => {
  const cycle: { child?: unknown } = {}; cycle.child = cycle;
  for (const business of [cycle, { value: BigInt(1) }, { toJSON() { return { receipt: "owned" }; } }, { toJSON() { return { postCommitWarnings: [] }; } }]) {
    expect(() => auditedWriteResult(business, { audit, changed: [] })).toThrow();
    expect(() => committedWrite(business, audit, [])).toThrow();
  }
});

it.each([null, 7, "value", ["array"], new Date("2026-01-01"), new (class { value = 1; })()])("wraps non-plain business result %j", business => {
  expect(serializeWriteResult(committedWrite(business, audit, []), "fixture")).toEqual({ result: business, receipt });
});
it.each([
  [{ value: 1 }, { value: 1, receipt }],
  [{ receipt: "business" }, "Reserved MCP write metadata key"],
  [{ handlerReceipt: "business" }, { handlerReceipt: "business", receipt }],
  [{ receipt: null, handlerReceipt: "owned" }, "Reserved MCP write metadata key"],
  [{ postCommitWarnings: ["owned"] }, "Reserved MCP write metadata key"],
  [Object.assign(Object.create(null), { value: 2 }), { value: 2, receipt }],
])("preserves business-owned collision fields %j", (business, expected) => {
  if (typeof expected === "string") {
    expect(() => serializeWriteResult(committedWrite(business, audit, []), "fixture")).toThrow(expected);
  } else {
    expect(serializeWriteResult(committedWrite(business, audit, []), "fixture")).toEqual(expected);
  }
});
it("orders and deduplicates warnings without overwriting any business collision", () => {
  const business = { receipt: "owned", handlerReceipt: "also owned", postCommitWarnings: null };
  expect(() => serializeWriteResult(committedWrite(business, audit, [], ["CACHE_INVALIDATION_FAILED", "CACHE_INVALIDATION_FAILED"]), "fixture")).toThrow("Reserved MCP write metadata key");
  expect(serializeWriteResult(committedWrite({}, audit, [], ["CACHE_INVALIDATION_FAILED", "CACHE_INVALIDATION_FAILED"]), "fixture"))
    .toEqual({ receipt, postCommitWarnings: ["CACHE_INVALIDATION_FAILED"] });
});
it.each([{ receipt: null }, { receipt: "owned" }, { postCommitWarnings: [] }])("rejects reserved metadata collision %j", business => {
  expect(() => serializeWriteResult(committedWrite(business, audit, []), "fixture")).toThrow("Reserved MCP write metadata key");
});
it("unions duplicate row columns commutatively and retains an empty-only deletion marker", () => {
  const entries = [
    { entityType: "track", entityId: "same", fields: ["name"] },
    { entityType: "track", entityId: "same", fields: [] },
    { entityType: "track", entityId: "same", fields: ["listed", "name"] },
  ];
  for (const permutation of [[0,1,2], [0,2,1], [1,0,2], [1,2,0], [2,0,1], [2,1,0]]) {
    const changes = [...permutation.map(i => entries[i]), { entityType: "track", entityId: "deleted", fields: [] }];
    expect(serializeWriteResult(committedWrite({}, audit, changes), "fixture")).toEqual({ receipt: { ...receipt, changed: [
      { entityType: "track", entityId: "deleted", fields: [] },
      { entityType: "track", entityId: "same", fields: ["listed", "name"] },
    ] } });
  }
  expect(entries.map(row => row.fields)).toEqual([["name"], [], ["listed", "name"]]);
});
it("keeps null and JSON columns, omits undefined and never copies values or nested keys", () => {
  expect(writtenColumns({ key: "sentinel", providerConfig: { nestedSecret: "sentinel" }, name: null, absent: undefined, extra: true }, ["key", "name", "absent", "providerConfig"]))
    .toEqual(["key", "name", "providerConfig"]);
});
it("sorts actual rows and field names, retaining delete and recreate entries", () => {
  const changes = [
    { entityType: "section", entityId: "old", fields: [] },
    { entityType: "section", entityId: "new", fields: ["key", "config", "key"] },
    { entityType: "event", entityId: "event", fields: ["name"] },
  ];
  expect(serializeWriteResult(committedWrite({}, audit, changes), "fixture")).toEqual({ receipt: { ...receipt, changed: [changes[2], { ...changes[1], fields: ["config", "key"] }, changes[0]] } });
  expect(changes[1].fields).toEqual(["key", "config", "key"]);
});
it("cannot serialize an internal carrier or mistake a business object for one", () => {
  expect(() => JSON.stringify(committedWrite({}, audit, []))).toThrow("Internal MCP write carrier");
  const business = { businessResult: 1, receiptRecord: audit, receipt: "owned" };
  expect(serializeWriteResult(business, "fixture")).toBe(business);
});

it("serializes missing receipts through the typed warning vocabulary and deduplication", () => {
  const warnings: PostCommitWarning[] = ["RECEIPT_UNAVAILABLE", "CACHE_INVALIDATION_FAILED", "RECEIPT_UNAVAILABLE"];
  expect(serializeWriteResult(committedWithoutReceipt({ created: true }, warnings), "create_track"))
    .toEqual({ created: true, postCommitWarnings: ["RECEIPT_UNAVAILABLE", "CACHE_INVALIDATION_FAILED"] });
  expect(serializeWriteResult(committedWithoutReceipt(null), "create_track"))
    .toEqual({ result: null, postCommitWarnings: ["RECEIPT_UNAVAILABLE"] });
  expect(() => serializeWriteResult(committedWithoutReceipt({ receipt: "owned" }), "create_track"))
    .toThrow("Reserved MCP write metadata key");
  // @ts-expect-error Undeclared warning codes must not reach a carrier.
  committedWithoutReceipt({}, ["RECEIPT_UNAVAILBLE"]);
});

it.each([new Date(NaN), "private-format-sentinel", null, Object.assign(new Date(), { toISOString: () => "private-format-sentinel" })])("preserves business success for unusable audit dates %j", createdAt => {
  const invalidAudit = { ...audit, createdAt } as typeof audit;
  expect(serializeWriteResult(committedWrite({ id: "saved" }, invalidAudit, [], ["RECEIPT_UNAVAILABLE"]), "fixture"))
    .toEqual({ id: "saved", postCommitWarnings: ["RECEIPT_UNAVAILABLE"] });
});
it("preserves business success when a post-commit date serializer throws", () => {
  const createdAt = new Date(); createdAt.toISOString = () => { throw new Error("private-format-sentinel"); };
  expect(serializeWriteResult(committedWrite({ id: "saved" }, { ...audit, createdAt }, []), "fixture"))
    .toEqual({ id: "saved", postCommitWarnings: ["RECEIPT_UNAVAILABLE"] });
});
it("orders exact code-unit tuples without locale, reversed fields or delimiter collisions", () => {
  const tuples = [["A", "z"], ["a", ""], ["a", "\0b"], ["a", "!"], ["a", "A"], ["a", "a"], ["a", "aa"], ["a", "é"], ["a\0", "b"], ["aa", ""], ["é", "a"]];
  const changed = tuples.map(([entityType, entityId]) => ({ entityType, entityId, fields: ["Z", "a", "é"] }));
  const input = [...changed].reverse().map(row => ({ ...row, fields: ["é", "a", "Z", "a"] }));
  input.push({ ...input[0], fields: ["Z"] });
  expect(serializeWriteResult(committedWrite({}, audit, input), "fixture")).toEqual({ receipt: { ...receipt, changed } });
  // These plausible mutations must produce a different observable result.
  expect([...changed].sort((a, b) => a.entityType.localeCompare(b.entityType) || a.entityId.localeCompare(b.entityId))).not.toEqual(changed);
  expect([...changed].sort((a, b) => a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0)).not.toEqual(changed);
  expect(new Set(changed.map(row => row.entityType + "\0" + row.entityId)).size).toBeLessThan(changed.length);
});
