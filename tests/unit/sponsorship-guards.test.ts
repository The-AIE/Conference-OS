/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from "vitest";

import { requireEventId, requireRecordId } from "@/lib/services/sponsorship-guards";

describe("requireEventId", () => {
  it("accepts a non-empty event id", () => {
    expect(() => requireEventId("evt_1")).not.toThrow();
  });

  it("rejects a blank event id so it cannot match every row", () => {
    expect(() => requireEventId("")).toThrow("Event is required.");
  });

  it("rejects a non-string event id such as a Prisma filter object", () => {
    expect(() => requireEventId({ not: "" } as unknown as string)).toThrow("Event is required.");
    expect(() => requireEventId(undefined as unknown as string)).toThrow("Event is required.");
    expect(() => requireEventId(7 as unknown as string)).toThrow("Event is required.");
  });
});

describe("requireRecordId", () => {
  it("accepts a concrete booth ID", () => {
    expect(() => requireRecordId("booth_1", "Booth")).not.toThrow();
  });

  it.each(["", { not: "" }, undefined, 42])("rejects invalid purchase ID %j", (id) => {
    expect(() => requireRecordId(id as string, "Purchase")).toThrow("Purchase is required.");
  });
});
