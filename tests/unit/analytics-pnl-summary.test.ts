/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  getEventPnl: vi.fn(),
  getRevenueDashboard: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/event-permission", () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
vi.mock("@/lib/services/expenses", () => ({
  getEventPnl: mocks.getEventPnl,
}));
vi.mock("@/lib/services/revenue-dashboard", () => ({
  getRevenueDashboard: mocks.getRevenueDashboard,
}));

import { getAnalyticsPnlSummary } from "../../src/app/(admin)/organizer/events/[slug]/analytics/actions";

describe("getAnalyticsPnlSummary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.getEventPnl.mockResolvedValue({
      sponsorship: { planCents: 50_000_00, actualCents: 40_000_00 },
      tickets: { planCents: 30_000_00, actualCents: 25_000_00 },
      expenses: { budgetedCents: 40_000_00, actualCents: 35_000_00 },
      revenue: { planCents: 80_000_00, actualCents: 65_000_00 },
      net: { planCents: 40_000_00, actualCents: 30_000_00 },
      margin: { plan: 0.5, actual: 30_000_00 / 65_000_00 },
    });
    mocks.getRevenueDashboard.mockResolvedValue({
      streams: [],
      ticketBreakdown: [],
      totals: {
        key: "totals",
        label: "Total",
        planCents: 80_000_00,
        actualCents: 65_000_00,
        targetCents: 70_000_00,
        pctToTarget: 65_000_00 / 70_000_00,
        pctToPlan: 65_000_00 / 80_000_00,
        varianceToPlanCents: -15_000_00,
      },
      net: {
        planCents: 40_000_00,
        actualCents: 30_000_00,
        targetCents: 30_000_00,
      },
    });
  });

  it("maps getEventPnl + revenue targets into a dashboard summary (no ad-hoc math)", async () => {
    const summary = await getAnalyticsPnlSummary("evt_123");

    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventId: "evt_123",
    });
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.getEventPnl).toHaveBeenCalledWith("evt_123");
    expect(mocks.getRevenueDashboard).toHaveBeenCalledWith("evt_123");

    expect(summary).toEqual({
      revenuePlanCents: 80_000_00,
      revenueActualCents: 65_000_00,
      expensesBudgetedCents: 40_000_00,
      expensesActualCents: 35_000_00,
      expensesVarianceCents: -5_000_00,
      netPlanCents: 40_000_00,
      netActualCents: 30_000_00,
      marginPlan: 0.5,
      marginActual: 30_000_00 / 65_000_00,
      revenueTargetCents: 70_000_00,
      varianceToTargetCents: -5_000_00,
    });
  });

  it("returns null target variance when no organizer target is set", async () => {
    mocks.getRevenueDashboard.mockResolvedValue({
      streams: [],
      ticketBreakdown: [],
      totals: {
        key: "totals",
        label: "Total",
        planCents: 0,
        actualCents: 0,
        targetCents: null,
        pctToTarget: null,
        pctToPlan: null,
        varianceToPlanCents: 0,
      },
      net: { planCents: 0, actualCents: 0, targetCents: null },
    });
    mocks.getEventPnl.mockResolvedValue({
      sponsorship: { planCents: 0, actualCents: 0 },
      tickets: { planCents: 0, actualCents: 0 },
      expenses: { budgetedCents: 0, actualCents: 0 },
      revenue: { planCents: 0, actualCents: 0 },
      net: { planCents: 0, actualCents: 0 },
      margin: { plan: null, actual: null },
    });

    const summary = await getAnalyticsPnlSummary("evt_empty");

    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventId: "evt_empty",
    });
    expect(summary.revenueTargetCents).toBeNull();
    expect(summary.varianceToTargetCents).toBeNull();
    expect(summary.expensesVarianceCents).toBe(0);
    expect(summary.netActualCents).toBe(0);
  });

  it("reads no budget data when requireEventPermission denies", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));

    await expect(getAnalyticsPnlSummary("evt_123")).rejects.toThrow("Unauthorized");
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventId: "evt_123",
    });
    expect(mocks.getEventPnl).not.toHaveBeenCalled();
    expect(mocks.getRevenueDashboard).not.toHaveBeenCalled();
  });
});
