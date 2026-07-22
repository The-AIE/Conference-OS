'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { getEventPnl } from '@/lib/services/expenses';
import { getRevenueDashboard } from '@/lib/services/revenue-dashboard';
import type { PnlStatement } from '@/lib/expenses-core';

export interface AnalyticsData {
  totalRegistrations: number;
  confirmedRegistrations: number;
  checkedInRegistrations: number;
  cancelledRegistrations: number;
  registrationsByTicketType: Record<string, number>;
  registrationsByStatus: Record<string, number>;
  registrationTimeline: Array<{ date: string; count: number }>;
  checkInRate: number;
  /** Real ESP sync counts from Registration.espSynced — never fabricated. */
  espSyncedCount: number;
  espPendingCount: number;
  /** Total CFP submissions for the event. */
  cfpSubmissionCount: number;
  /** Total scholarship applications for the event. */
  scholarshipApplicationCount: number;
}

/**
 * Serializable Budget / P&L snapshot for the analytics dashboard card.
 * Sourced via getEventPnl (expenses-core computePnl) + revenue-dashboard
 * totals for optional target variance — never recomputed ad hoc.
 */
export interface AnalyticsPnlSummary {
  revenuePlanCents: number;
  revenueActualCents: number;
  expensesBudgetedCents: number;
  expensesActualCents: number;
  /** Expense actual − budgeted (positive = over budget). */
  expensesVarianceCents: number;
  netPlanCents: number;
  netActualCents: number;
  marginPlan: number | null;
  marginActual: number | null;
  /** Organizer revenue target total, null when none set. */
  revenueTargetCents: number | null;
  /** actual revenue − target; null when no target. */
  varianceToTargetCents: number | null;
}

function toPnlSummary(
  pnl: PnlStatement,
  revenueTargetCents: number | null
): AnalyticsPnlSummary {
  return {
    revenuePlanCents: pnl.revenue.planCents,
    revenueActualCents: pnl.revenue.actualCents,
    expensesBudgetedCents: pnl.expenses.budgetedCents,
    expensesActualCents: pnl.expenses.actualCents,
    expensesVarianceCents: pnl.expenses.actualCents - pnl.expenses.budgetedCents,
    netPlanCents: pnl.net.planCents,
    netActualCents: pnl.net.actualCents,
    marginPlan: pnl.margin.plan,
    marginActual: pnl.margin.actual,
    revenueTargetCents,
    varianceToTargetCents:
      revenueTargetCents == null
        ? null
        : pnl.revenue.actualCents - revenueTargetCents,
  };
}

/**
 * Server-side Budget/P&L summary for the event analytics dashboard (#272).
 * Reuses getEventPnl + getRevenueDashboard — no parallel money math.
 */
export async function getAnalyticsPnlSummary(
  eventId: string
): Promise<AnalyticsPnlSummary> {
  await requireAdmin();

  try {
    const [pnl, revenue] = await Promise.all([
      getEventPnl(eventId),
      getRevenueDashboard(eventId),
    ]);
    return toPnlSummary(pnl, revenue.totals.targetCents);
  } catch (error) {
    console.error('getAnalyticsPnlSummary error:', error);
    throw new Error('Failed to get budget/P&L summary');
  }
}

export async function getAnalyticsData(eventId: string): Promise<AnalyticsData> {
  await requireAdmin();

  try {
    // Get all registrations for the event
    const [registrations, cfpSubmissionCount, scholarshipApplicationCount] =
      await Promise.all([
        prisma.registration.findMany({
          where: { eventId },
          select: {
            status: true,
            createdAt: true,
            checkInAt: true,
            espSynced: true,
            ticketType: { select: { name: true } },
          },
        }),
        prisma.cfpSubmission.count({ where: { eventId } }),
        prisma.scholarshipApplication.count({ where: { eventId } }),
      ]);

    // Calculate status counts
    const statusCounts: Record<string, number> = {};
    registrations.forEach((reg) => {
      statusCounts[reg.status] = (statusCounts[reg.status] || 0) + 1;
    });

    // Calculate ticket type breakdown
    const ticketTypeCounts: Record<string, number> = {};
    registrations.forEach((reg) => {
      const ticketName = reg.ticketType.name;
      ticketTypeCounts[ticketName] = (ticketTypeCounts[ticketName] || 0) + 1;
    });

    // Build registration timeline (group by date)
    const timelineMap = new Map<string, number>();
    registrations.forEach((reg) => {
      const dateStr = reg.createdAt.toISOString().split('T')[0];
      timelineMap.set(dateStr, (timelineMap.get(dateStr) || 0) + 1);
    });

    const timeline = Array.from(timelineMap.entries())
      .sort(([dateA], [dateB]) => dateA.localeCompare(dateB))
      .map(([date, count]) => ({ date, count }));

    // Calculate totals
    const totalRegistrations = registrations.length;
    const confirmedRegistrations = statusCounts['CONFIRMED'] || 0;
    const checkedInRegistrations = statusCounts['CHECKED_IN'] || 0;
    const cancelledRegistrations = statusCounts['CANCELLED'] || 0;
    const checkInRate = totalRegistrations === 0 ? 0 : Math.round((checkedInRegistrations / totalRegistrations) * 100);
    const espSyncedCount = registrations.filter((r) => r.espSynced).length;
    const espPendingCount = totalRegistrations - espSyncedCount;

    return {
      totalRegistrations,
      confirmedRegistrations,
      checkedInRegistrations,
      cancelledRegistrations,
      registrationsByTicketType: ticketTypeCounts,
      registrationsByStatus: statusCounts,
      registrationTimeline: timeline,
      checkInRate,
      espSyncedCount,
      espPendingCount,
      cfpSubmissionCount,
      scholarshipApplicationCount,
    };
  } catch (error) {
    console.error('getAnalyticsData error:', error);
    throw new Error('Failed to get analytics data');
  }
}
