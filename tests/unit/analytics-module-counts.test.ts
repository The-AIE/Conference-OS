/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  registrationGroupBy: vi.fn(),
  registrationCount: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  queryRaw: vi.fn(),
  cfpCount: vi.fn(),
  scholarshipCount: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/event-permission", () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    registration: {
      groupBy: mocks.registrationGroupBy,
      count: mocks.registrationCount,
    },
    ticketType: { findMany: mocks.ticketTypeFindMany },
    $queryRaw: mocks.queryRaw,
    cfpSubmission: { count: mocks.cfpCount },
    scholarshipApplication: { count: mocks.scholarshipCount },
  },
}));

import { getAnalyticsData } from "../../src/app/(admin)/organizer/events/[slug]/analytics/actions";

describe("getAnalyticsData module counts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    // #450: aggregation happens in the database, not in JS. The action issues
    // two groupBy calls (by status, by ticketTypeId).
    mocks.registrationGroupBy.mockImplementation(
      async (args: { by: string[] }) => {
        if (args.by.includes("status")) {
          return [
            { status: "CONFIRMED", _count: { _all: 2 } },
            { status: "CHECKED_IN", _count: { _all: 1 } },
          ];
        }
        return [
          { ticketTypeId: "tt_general", _count: { _all: 2 } },
          { ticketTypeId: "tt_vip", _count: { _all: 1 } },
        ];
      }
    );
    mocks.ticketTypeFindMany.mockResolvedValue([
      { id: "tt_general", name: "General" },
      { id: "tt_vip", name: "VIP" },
    ]);
    mocks.queryRaw.mockResolvedValue([
      { date: new Date("2026-01-01T00:00:00Z"), count: BigInt(1) },
      { date: new Date("2026-01-02T00:00:00Z"), count: BigInt(2) },
    ]);
    // Real synced count from the DB — never fabricated from loaded rows.
    mocks.registrationCount.mockResolvedValue(2);
    mocks.cfpCount.mockResolvedValue(7);
    mocks.scholarshipCount.mockResolvedValue(4);
  });

  it("returns real ESP/CFP/scholarship counts (never fabricates synced status)", async () => {
    const data = await getAnalyticsData("evt_123");

    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventId: "evt_123",
    });
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.registrationGroupBy).toHaveBeenCalledWith({
      by: ["status"],
      where: { eventId: "evt_123" },
      _count: { _all: true },
    });
    expect(mocks.registrationGroupBy).toHaveBeenCalledWith({
      by: ["ticketTypeId"],
      where: { eventId: "evt_123" },
      _count: { _all: true },
    });
    expect(mocks.registrationCount).toHaveBeenCalledWith({
      where: { eventId: "evt_123", espSynced: true },
    });
    expect(mocks.cfpCount).toHaveBeenCalledWith({
      where: { eventId: "evt_123" },
    });
    expect(mocks.scholarshipCount).toHaveBeenCalledWith({
      where: { eventId: "evt_123" },
    });

    expect(data.espSyncedCount).toBe(2);
    expect(data.espPendingCount).toBe(1);
    expect(data.cfpSubmissionCount).toBe(7);
    expect(data.scholarshipApplicationCount).toBe(4);
    expect(data.totalRegistrations).toBe(3);
    expect(data.checkedInRegistrations).toBe(1);
    expect(data.registrationsByTicketType).toEqual({ General: 2, VIP: 1 });
    expect(data.registrationTimeline).toEqual([
      { date: "2026-01-01", count: 1 },
      { date: "2026-01-02", count: 2 },
    ]);
  });

  it("reads no registration data when requireEventPermission denies", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));

    await expect(getAnalyticsData("evt_123")).rejects.toThrow("Unauthorized");
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventId: "evt_123",
    });
    expect(mocks.registrationGroupBy).not.toHaveBeenCalled();
    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(mocks.registrationCount).not.toHaveBeenCalled();
    expect(mocks.cfpCount).not.toHaveBeenCalled();
    expect(mocks.scholarshipCount).not.toHaveBeenCalled();
    expect(mocks.ticketTypeFindMany).not.toHaveBeenCalled();
  });
});
