/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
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
  expect(crmCollisionSnapshotFingerprint({ ...snapshot, unselected: "ignored" }))
    .toBe(JSON.stringify(snapshot));
});
