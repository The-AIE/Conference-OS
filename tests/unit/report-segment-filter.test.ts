/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { toCsv } from "@/lib/reports/csv";
import type { ReportResult } from "@/lib/reports/types";

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  savedSegmentFindFirst: vi.fn(),
  registrationFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    savedSegment: { findFirst: mocks.savedSegmentFindFirst },
    registration: { findMany: mocks.registrationFindMany },
  },
}));

import { resolveReport } from "@/lib/reports/resolve";
import {
  andRegistrationWhere,
  ReportSegmentError,
  resolveSavedSegmentWhere,
} from "@/lib/reports/runner-utils";

const EVENT = {
  id: "evt_home",
  name: "Home Event",
  slug: "home-event",
  timezone: "America/New_York",
  logoUrl: null,
  themePrimaryColor: null,
  themeAccentColor: null,
};

const SEGMENT_DEF = {
  op: "and" as const,
  conditions: [{ field: "status", op: "eq" as const, value: "CONFIRMED" }],
};

function regRow(id: string, status: string) {
  return {
    id,
    firstName: "Ada",
    lastName: "Lovelace",
    email: `${id}@example.com`,
    organization: "Analytical Engines",
    jobTitle: "Mathematician",
    status,
    checkInAt: null,
    createdAt: new Date("2026-07-01T12:00:00.000Z"),
    ticketType: { name: "General", isVendor: false },
  };
}

describe("resolveSavedSegmentWhere (#474)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns null when no segment is requested", async () => {
    await expect(resolveSavedSegmentWhere("evt_home", undefined)).resolves.toBe(
      null
    );
    expect(mocks.savedSegmentFindFirst).not.toHaveBeenCalled();
  });

  it("compiles an event-scoped segment definition", async () => {
    mocks.savedSegmentFindFirst.mockResolvedValue({
      id: "clsegconfirmed0001",
      definition: SEGMENT_DEF,
    });

    const where = await resolveSavedSegmentWhere(
      "evt_home",
      "clsegconfirmed0001"
    );
    expect(mocks.savedSegmentFindFirst).toHaveBeenCalledWith({
      where: { id: "clsegconfirmed0001", eventId: "evt_home" },
      select: { id: true, definition: true },
    });
    expect(where).toEqual({ status: "CONFIRMED" });
  });

  it("rejects missing or cross-event segment ids", async () => {
    mocks.savedSegmentFindFirst.mockResolvedValue(null);
    await expect(
      resolveSavedSegmentWhere("evt_home", "clsegother0000001")
    ).rejects.toBeInstanceOf(ReportSegmentError);
    await expect(
      resolveSavedSegmentWhere("evt_home", "clsegother0000001")
    ).rejects.toThrow(/not found for this event/i);
  });

  it("rejects uncompilable segment definitions", async () => {
    mocks.savedSegmentFindFirst.mockResolvedValue({
      id: "clsegbad000000001",
      definition: { op: "and", conditions: [] },
    });
    await expect(
      resolveSavedSegmentWhere("evt_home", "clsegbad000000001")
    ).rejects.toBeInstanceOf(ReportSegmentError);
  });

  it("ANDs segment filters into a base Registration where", () => {
    expect(
      andRegistrationWhere(
        { eventId: "evt_home", status: { not: "CANCELLED" } },
        { isScholarship: true }
      )
    ).toEqual({
      AND: [
        { eventId: "evt_home", status: { not: "CANCELLED" } },
        { isScholarship: true },
      ],
    });
    expect(
      andRegistrationWhere({ eventId: "evt_home" }, null)
    ).toEqual({ eventId: "evt_home" });
  });
});

describe("resolveReport with SavedSegment filter (#474)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindUnique.mockResolvedValue(EVENT);
  });

  it("applies the segment to the attendees runner query", async () => {
    mocks.savedSegmentFindFirst.mockResolvedValue({
      id: "clsegconfirmed0001",
      definition: SEGMENT_DEF,
    });
    mocks.registrationFindMany.mockResolvedValue([
      regRow("reg_1", "CONFIRMED"),
    ]);

    const resolved = await resolveReport("home-event", {
      reportKey: "attendees",
      filters: { savedSegmentId: "clsegconfirmed0001" },
    });

    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    expect(mocks.savedSegmentFindFirst).toHaveBeenCalledWith({
      where: { id: "clsegconfirmed0001", eventId: "evt_home" },
      select: { id: true, definition: true },
    });
    expect(mocks.registrationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [{ eventId: "evt_home" }, { status: "CONFIRMED" }],
        },
      })
    );
    expect(resolved.value.result.rowCount).toBe(1);
    expect(resolved.value.result.summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: "Matching registrations",
          value: 1,
        }),
      ])
    );
  });

  it("fails closed on unknown / cross-event segment ids", async () => {
    mocks.savedSegmentFindFirst.mockResolvedValue(null);

    const resolved = await resolveReport("home-event", {
      reportKey: "attendees",
      filters: { savedSegmentId: "clsegforeign000001" },
    });

    expect(resolved).toEqual({
      ok: false,
      code: "invalid_request",
      error: "Saved segment not found for this event",
    });
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
  });

  it("keeps preview rows consistent with a CSV export under a segment filter", async () => {
    mocks.savedSegmentFindFirst.mockResolvedValue({
      id: "clsegconfirmed0001",
      definition: SEGMENT_DEF,
    });
    mocks.registrationFindMany.mockResolvedValue([
      regRow("reg_1", "CONFIRMED"),
      regRow("reg_2", "CONFIRMED"),
    ]);

    const resolved = await resolveReport("home-event", {
      reportKey: "attendees",
      filters: { savedSegmentId: "clsegconfirmed0001" },
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    const result = resolved.value.result;
    const csv = toCsv(result as ReportResult);
    // Both matching emails appear in CSV; summary uses filtered row count.
    expect(csv).toContain("reg_1@example.com");
    expect(csv).toContain("reg_2@example.com");
    expect(result.rowCount).toBe(2);
    expect(result.summary[0]).toEqual({
      label: "Matching registrations",
      value: 2,
    });
  });
});
