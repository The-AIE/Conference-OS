/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  registrationFindMany: vi.fn(),
  cfpCount: vi.fn(),
  scholarshipCount: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/db", () => ({
  prisma: {
    registration: { findMany: mocks.registrationFindMany },
    cfpSubmission: { count: mocks.cfpCount },
    scholarshipApplication: { count: mocks.scholarshipCount },
  },
}));

import { getAnalyticsData } from "../../src/app/(admin)/organizer/events/[slug]/analytics/actions";

describe("getAnalyticsData module counts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.registrationFindMany.mockResolvedValue([
      {
        status: "CONFIRMED",
        createdAt: new Date("2026-01-01T12:00:00Z"),
        checkInAt: null,
        espSynced: true,
        ticketType: { name: "General" },
      },
      {
        status: "CONFIRMED",
        createdAt: new Date("2026-01-02T12:00:00Z"),
        checkInAt: null,
        espSynced: false,
        ticketType: { name: "General" },
      },
      {
        status: "CHECKED_IN",
        createdAt: new Date("2026-01-02T15:00:00Z"),
        checkInAt: new Date("2026-01-10T09:00:00Z"),
        espSynced: true,
        ticketType: { name: "VIP" },
      },
    ]);
    mocks.cfpCount.mockResolvedValue(7);
    mocks.scholarshipCount.mockResolvedValue(4);
  });

  it("returns real ESP/CFP/scholarship counts (never fabricates synced status)", async () => {
    const data = await getAnalyticsData("evt_123");

    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.registrationFindMany).toHaveBeenCalledWith({
      where: { eventId: "evt_123" },
      select: {
        status: true,
        createdAt: true,
        checkInAt: true,
        espSynced: true,
        ticketType: { select: { name: true } },
      },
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
  });
});
