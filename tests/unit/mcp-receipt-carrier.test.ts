/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it } from "vitest";
import { committedWrite, serializeWriteResult, writtenColumns } from "@/lib/mcp-tools/receipt";

const audit = { id: "stored-audit", createdAt: new Date("2026-12-01T01:02:03.456Z") };
const receipt = { auditId: audit.id, tool: "fixture", at: audit.createdAt.toISOString(), changed: [] };

it.each([null, 7, "value", ["array"], new Date("2026-01-01"), new (class { value = 1; })()])("wraps non-plain business result %j", business => {
  expect(serializeWriteResult(committedWrite(business, audit, []), "fixture")).toEqual({ result: business, receipt });
});
it.each([
  [{ value: 1 }, { value: 1, receipt }],
  [{ receipt: "business" }, { handlerReceipt: "business", receipt }],
  [{ handlerReceipt: "business" }, { handlerReceipt: "business", receipt }],
  [{ receipt: null, handlerReceipt: "owned" }, { result: { receipt: null, handlerReceipt: "owned" }, receipt }],
  [{ postCommitWarnings: ["owned"] }, { result: { postCommitWarnings: ["owned"] }, receipt }],
  [Object.assign(Object.create(null), { value: 2 }), { value: 2, receipt }],
])("preserves business-owned collision fields %j", (business, expected) => {
  expect(serializeWriteResult(committedWrite(business, audit, []), "fixture")).toEqual(expected);
});
it("orders and deduplicates warnings without overwriting any business collision", () => {
  const business = { receipt: "owned", handlerReceipt: "also owned", postCommitWarnings: null };
  expect(serializeWriteResult(committedWrite(business, audit, [], ["CACHE_INVALIDATION_FAILED", "CACHE_INVALIDATION_FAILED"]), "fixture")).toEqual({
    result: business, receipt, postCommitWarnings: ["CACHE_INVALIDATION_FAILED"],
  });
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
