/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { checkCrmCollisionSnapshotFreshness, crmCollisionSnapshotFingerprint, CRM_COLLISION_SNAPSHOT_SELECT, crmCollisionSnapshotWhere, validateCrmCollisionReviewToken } from "@/lib/crm/collision-snapshot";

import * as snapshotModule from "@/lib/crm/collision-snapshot";
import { crmCollisionReviewRow } from "@/lib/crm/collision-review-row";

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
  expect(() => crmCollisionSnapshotFingerprint(snapshot)).not.toThrow();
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
    `v2:${createHash("sha256").update(JSON.stringify(snapshot)).digest("hex")}`).toBe(true);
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
    expect(/^v2:[a-f0-9]{64}$/.test(fingerprint)).toBe(true);
    // Fixed independent fixture, never enumerate the production schema to build the oracle.
    const preimage = JSON.stringify(expected);
    expect(fingerprint === `v2:${createHash("sha256").update(preimage).digest("hex")}`).toBe(true);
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

it("emits exactly one bounded production log for malformed data and keeps the client error private", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  vi.stubEnv("NODE_ENV", "production");
  try {
    const token = crmCollisionSnapshotFingerprint(snapshot);
    for (const field of Object.keys(snapshot)) {
      warn.mockClear();
      const row = { ...snapshot, id: "collision-fixture", [field]: { private: "provider-private-payload" } };
      expect(checkCrmCollisionSnapshotFreshness(row, token)).toEqual({
        ok: false, error: "Stored collision details are unusable. Reload the queue; if this persists, contact an organizer.",
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]).toHaveLength(1);
      const line = warn.mock.calls[0][0];
      expect(JSON.parse(line)).toEqual({
        level: "warn", message: "Invalid collision snapshot", time: expect.any(String),
        service: "conference-os", env: "production", scope: "crm-collision-snapshot",
        code: "CRM_COLLISION_SNAPSHOT_INVALID", context: { collisionId: "collision-fixture" },
      });
      for (const privateValue of [token, snapshot.incomingEmail, "provider-private-payload", "incomingEventId", "stack", "fingerprint"]) {
        expect(line.includes(privateValue)).toBe(false);
      }
    }
    expect(error).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
    warn.mockRestore();
    error.mockRestore();
    info.mockRestore();
  }
});

it("refuses every legacy token and compares unchanged v2 snapshots exactly", () => {
  const row = { ...snapshot, id: "collision-fixture" };
  const token = crmCollisionSnapshotFingerprint(snapshot);
  expect(checkCrmCollisionSnapshotFreshness(row, token)).toEqual({ ok: true, snapshot });
  for (const legacy of [token.slice(3), "legacy", `v1:${token.slice(3)}`]) {
    expect(validateCrmCollisionReviewToken(legacy)).toEqual({
      ok: false, error: legacy === "legacy" ? "Invalid snapshot fingerprint — refresh and try again." : "This review token is old — reload the collision queue and try again.",
    });
  }
});

it("unversioned review tokens require a reload", () => {
  expect(validateCrmCollisionReviewToken(crmCollisionSnapshotFingerprint(snapshot).slice(3))).toEqual({
    ok: false, error: "This review token is old — reload the collision queue and try again.",
  });
});
it("v2 unchanged review tokens pass boundary validation and freshness", () => {
  const token = crmCollisionSnapshotFingerprint(snapshot);
  expect(validateCrmCollisionReviewToken(token)).toEqual({ ok: true, fingerprint: token });
  expect(checkCrmCollisionSnapshotFreshness({ ...snapshot, id: "fixture" }, token)).toEqual({ ok: true, snapshot });
});
function changed(change: Partial<import("@/lib/crm/collision-snapshot").CrmCollisionSnapshot>) {
  expect(checkCrmCollisionSnapshotFreshness({ ...snapshot, ...change, id: "fixture" }, crmCollisionSnapshotFingerprint(snapshot))).toEqual({
    ok: false, error: "This collision's details changed since you loaded it — refresh and try again.",
  });
}
it("v2 scalar changes require refreshed details", () => changed({ source: "changed" }));
it("v2 null versus empty values require refreshed details", () => changed({ incomingCompanyName: "" }));
it("v2 list order changes require refreshed details", () => changed({ incomingTags: ["two", "one"] }));
it("v2 duplicate list values require refreshed details", () => changed({ incomingTags: ["one", "two", "two"] }));
it("malformed client token data fails with fixed privacy-safe results", () => {
  for (const token of [undefined, null, "", " "]) {
    expect(validateCrmCollisionReviewToken(token)).toEqual({ ok: false, error: "Missing snapshot fingerprint — refresh and try again." });
  }
  for (const token of [123, {}, [], "legacy", "v2:bad", `v2:${"g".repeat(64)}`, `v2:${"a".repeat(63)}`]) {
    expect(validateCrmCollisionReviewToken(token)).toEqual({ ok: false, error: "Invalid snapshot fingerprint — refresh and try again." });
  }
});
it("unsupported future review token versions require a reload", () => {
  expect(validateCrmCollisionReviewToken(`v3:${"a".repeat(64)}`)).toEqual({
    ok: false, error: "This review token version is unsupported — reload the collision queue and try again.",
  });
});

it("classifies review token syntax with canonical unpadded versions", () => {
  const digest = "a".repeat(64);
  for (const [input, error] of [
    ["", "Missing snapshot fingerprint — refresh and try again."],
    ["v2:malformed", "Invalid snapshot fingerprint — refresh and try again."],
    [digest, "This review token is old — reload the collision queue and try again."],
    [`v1:${digest}`, "This review token is old — reload the collision queue and try again."],
    [`v2:${digest}\n`, "Invalid snapshot fingerprint — refresh and try again."],
    [`v01:${digest}`, "Invalid snapshot fingerprint — refresh and try again."],
    [`v02:${digest}`, "Invalid snapshot fingerprint — refresh and try again."],
    [`v0:${digest}`, "Invalid snapshot fingerprint — refresh and try again."],
    [`v3:${digest}`, "This review token version is unsupported — reload the collision queue and try again."],
  ]) expect(validateCrmCollisionReviewToken(input)).toEqual({ ok: false, error });
  expect(validateCrmCollisionReviewToken(`v2:${digest}`)).toEqual({ ok: true, fingerprint: `v2:${digest}` });
});

it("isolates an unusable review row without discarding valid rows or exposing subjects", () => {
  const valid = { ...snapshot, id: "valid", status: "open", createdAt: new Date(0) };
  const invalid = { ...valid, id: "invalid", incomingEventId: undefined };
  // Stored legacy rows may violate the generated Prisma type.
  expect(crmCollisionReviewRow(invalid as never)).toBeNull();
  expect(crmCollisionReviewRow(valid)).toMatchObject({ id: "valid", snapshotFingerprint: crmCollisionSnapshotFingerprint(snapshot) });
  expect(crmCollisionReviewRow(valid)).not.toHaveProperty("incomingEventId");
});


it("logs each rejected review row by collision ID without sentinel contents", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("NODE_ENV", "production");
  try {
    for (const field of Object.keys(snapshot)) {
      warn.mockClear();
      const row = { ...snapshot, id: "repair-collision", status: "open", createdAt: new Date(0),
        incomingEmail: "sentinel@example.test", incomingTags: ["sentinel-tag"],
        [field]: { private: "sentinel-payload" } };
      expect(crmCollisionReviewRow(row as never)).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0][0]);
      expect(JSON.parse(line).context).toEqual({ collisionId: "repair-collision" });
      for (const sentinel of ["sentinel@example.test", "sentinel-tag", "sentinel-payload", "incomingEmail", "incomingTags"]) {
        expect(line).not.toContain(sentinel);
      }
    }
  } finally { vi.unstubAllEnvs(); warn.mockRestore(); }
});

it("shares one safe parser and bounded warning across snapshot consumers", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("NODE_ENV", "production");
  try {
    const row = { ...snapshot, id: "private-parse-collision", status: "open", createdAt: new Date(0),
      incomingEmail: "sentinel@example.test", incomingTags: ["sentinel-tag"],
      get sourceLabel(): string { throw new Error("sentinel-thrown-parser-text"); } };
    for (const [consume, expected] of [
      [() => snapshotModule.safeParseCrmCollisionSnapshot(row, row.id), null],
      [() => crmCollisionReviewRow(row), null],
      [() => checkCrmCollisionSnapshotFreshness(row, crmCollisionSnapshotFingerprint(snapshot)),
        { ok: false, error: "Stored collision details are unusable. Reload the queue; if this persists, contact an organizer." }],
    ] as const) {
      warn.mockClear();
      expect(consume()).toEqual(expected);
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0][0]);
      expect(JSON.parse(line)).toMatchObject({ scope: "crm-collision-snapshot", code: "CRM_COLLISION_SNAPSHOT_INVALID",
        context: { collisionId: row.id } });
      expect(JSON.parse(line).context).toEqual({ collisionId: row.id });
      for (const sentinel of ["sentinel@example.test", "sentinel-tag", "sentinel-thrown-parser-text", "incomingEmail", "incomingTags", JSON.stringify(snapshot)]) {
        expect(line).not.toContain(sentinel);
      }
    }
  } finally { vi.unstubAllEnvs(); warn.mockRestore(); }
});
