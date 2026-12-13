/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { crmCollisionSnapshotFingerprint } from "@/lib/crm/local-core";

import { CRM_COLLISION_SNAPSHOT_SELECT, crmCollisionSnapshotWhere } from "@/lib/crm/collision-snapshot";

const snapshot = {
  incomingEmail: "person@example.test", incomingFirstName: "First", incomingLastName: "Last",
  incomingCompanyName: null, incomingJobTitle: null, incomingPhone: null, incomingEventId: "event",
  incomingTags: ["one", "two"], incomingRoleHints: ["sponsor", "speaker"],
  existingFirstName: "Previous", existingLastName: "Person", source: "csv_import", sourceLabel: null,
};

it("preserves null/empty and ordered array distinctions required by the atomic claim", () => {
  for (const change of [
    { incomingCompanyName: "" }, { incomingJobTitle: "" }, { incomingPhone: "" }, { sourceLabel: "" },
    { incomingTags: ["two", "one"] }, { incomingRoleHints: ["speaker", "sponsor"] },
    { incomingTags: ["one,two"] },
    { incomingFirstName: "First␟Last", incomingLastName: "" },
  ]) {
    expect(crmCollisionSnapshotFingerprint({ ...snapshot, ...change })).not.toBe(crmCollisionSnapshotFingerprint(snapshot));
  }
});

it("rejects every omitted or malformed snapshot field with a fixed privacy-safe error", () => {
  for (const field of Object.keys(snapshot)) {
    for (const bad of [undefined, 123, {}]) {
      expect(() => crmCollisionSnapshotFingerprint({ ...snapshot, [field]: bad }))
        .toThrow("Invalid collision snapshot — refresh and try again.");
    }
  }
  expect(() => crmCollisionSnapshotFingerprint({ ...snapshot, incomingTags: [undefined] }))
    .toThrow("Invalid collision snapshot — refresh and try again.");
});

it("pins the full listing and atomic projection independently of the production field declaration", () => {
  expect(CRM_COLLISION_SNAPSHOT_SELECT).toEqual({
    incomingEmail: true, incomingFirstName: true, incomingLastName: true,
    incomingCompanyName: true, incomingJobTitle: true, incomingPhone: true, incomingEventId: true,
    incomingTags: true, incomingRoleHints: true, existingFirstName: true, existingLastName: true,
    source: true, sourceLabel: true,
  });
  expect(crmCollisionSnapshotWhere(snapshot)).toEqual({
    incomingEmail: "person@example.test", incomingFirstName: "First", incomingLastName: "Last",
    incomingCompanyName: null, incomingJobTitle: null, incomingPhone: null, incomingEventId: "event",
    incomingTags: { equals: ["one", "two"] }, incomingRoleHints: { equals: ["sponsor", "speaker"] },
    existingFirstName: "Previous", existingLastName: "Person", source: "csv_import", sourceLabel: null,
  });
  expect(crmCollisionSnapshotFingerprint({ ...snapshot, unselected: "ignored" }) ===
    createHash("sha256").update(JSON.stringify(snapshot)).digest("hex")).toBe(true);
});

it("hashes the exact canonical JSON preimage used by every atomic predicate", () => {
  const changes = [
    {}, { incomingEmail: "changed@example.test" }, { incomingFirstName: null },
    { incomingFirstName: "" }, { incomingLastName: null }, { incomingLastName: "" },
    { incomingCompanyName: "" }, { incomingJobTitle: "" }, { incomingPhone: "" },
    { incomingPhone: "+12025550123" }, { incomingEventId: null }, { incomingEventId: "" },
    { incomingEventId: "other-event" }, { incomingTags: ["two", "one"] },
    { incomingTags: ["one", "two", "two"] }, { incomingTags: ["one,two"] },
    { incomingRoleHints: ["speaker", "sponsor"] }, { incomingRoleHints: ["sponsor", "speaker", "speaker"] },
    { existingFirstName: null }, { existingFirstName: "" }, { existingLastName: null },
    { existingLastName: "" }, { source: "historical_audit" }, { sourceLabel: "" },
  ];
  const fingerprints = new Set<string>();
  for (const change of changes) {
    const expected = { ...snapshot, ...change };
    const fingerprint = crmCollisionSnapshotFingerprint(expected);
    expect(/^[a-f0-9]{64}$/.test(fingerprint)).toBe(true);
    // Fixed independent fixture, never enumerate the production schema to build the oracle.
    const preimage = JSON.stringify(expected);
    expect(fingerprint === createHash("sha256").update(preimage).digest("hex")).toBe(true);
    const where = crmCollisionSnapshotWhere(expected);
    expect(JSON.stringify(Object.fromEntries(Object.entries(where).map(([field, value]) => [
      field, value && typeof value === "object" && "equals" in value ? value.equals : value,
    ]))) === preimage).toBe(true);
    expect(fingerprint.includes(expected.incomingEmail)).toBe(false);
    if (expected.incomingPhone) expect(fingerprint.includes(expected.incomingPhone)).toBe(false);
    if (expected.incomingEventId) expect(fingerprint.includes(expected.incomingEventId)).toBe(false);
    fingerprints.add(fingerprint);
  }
  expect(fingerprints.size).toBe(changes.length);
  // Object insertion order is not a snapshot change; array order is.
  expect(crmCollisionSnapshotFingerprint(Object.fromEntries(Object.entries(snapshot).reverse())))
    .toBe(crmCollisionSnapshotFingerprint(snapshot));
});
