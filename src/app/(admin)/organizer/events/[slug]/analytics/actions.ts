'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { prisma } from '@/lib/db';
import { requireEventPermission } from '@/lib/event-permission';
import { getEventPnl } from '@/lib/services/expenses';
import { getRevenueDashboard } from '@/lib/services/revenue-dashboard';
import type { PnlStatement } from '@/lib/expenses-core';

const log = createLogger("slug-analytics-actions");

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
 * Build the analytics P&L summary with getEventPnl and getRevenueDashboard so the dashboard shares
 * the canonical money calculations.
 */
export async function getAnalyticsPnlSummary(
  eventId: string
): Promise<AnalyticsPnlSummary> {
  await requireEventPermission('event:manage', { eventId });

  try {
    const [pnl, revenue] = await Promise.all([
      getEventPnl(eventId),
      getRevenueDashboard(eventId),
    ]);
    return toPnlSummary(pnl, revenue.totals.targetCents);
  } catch (error) {
    log.error('getAnalyticsPnlSummary error:', error);
    throw new Error('Failed to get budget/P&L summary');
  }
}

export async function getAnalyticsData(eventId: string): Promise<AnalyticsData> {
  await requireEventPermission('event:manage', { eventId });

  try {
    // Compute aggregates in the database to avoid loading every registration into memory.
    const [
      byStatus,
      byTicketType,
      timelineRows,
      espSyncedCount,
      cfpSubmissionCount,
      scholarshipApplicationCount,
    ] = await Promise.all([
      prisma.registration.groupBy({
        by: ['status'],
        where: { eventId },
        _count: { _all: true },
      }),
      prisma.registration.groupBy({
        by: ['ticketTypeId'],
        where: { eventId },
        _count: { _all: true },
      }),
      prisma.$queryRaw<Array<{ date: Date; count: bigint }>>`
        SELECT date_trunc('day', "createdAt") AS date, COUNT(*)::bigint AS count
        FROM "Registration"
        WHERE "eventId" = ${eventId}
        GROUP BY 1
        ORDER BY 1 ASC
      `,
      prisma.registration.count({ where: { eventId, espSynced: true } }),
      prisma.cfpSubmission.count({ where: { eventId } }),
      prisma.scholarshipApplication.count({ where: { eventId } }),
    ]);

    const statusCounts: Record<string, number> = {};
    let totalRegistrations = 0;
    for (const row of byStatus) {
      statusCounts[row.status] = row._count._all;
      totalRegistrations += row._count._all;
    }

    const ticketTypeIds = byTicketType.map((r) => r.ticketTypeId);
    const ticketTypes =
      ticketTypeIds.length === 0
        ? []
        : await prisma.ticketType.findMany({
            where: { id: { in: ticketTypeIds } },
            select: { id: true, name: true },
          });
    const ticketNameById = new Map(ticketTypes.map((t) => [t.id, t.name]));
    const ticketTypeCounts: Record<string, number> = {};
    for (const row of byTicketType) {
      const name = ticketNameById.get(row.ticketTypeId) ?? 'Unknown';
      ticketTypeCounts[name] = (ticketTypeCounts[name] || 0) + row._count._all;
    }

    const checkedInRegistrations = statusCounts['CHECKED_IN'] || 0;

    return {
      totalRegistrations,
      confirmedRegistrations: statusCounts['CONFIRMED'] || 0,
      checkedInRegistrations,
      cancelledRegistrations: statusCounts['CANCELLED'] || 0,
      registrationsByTicketType: ticketTypeCounts,
      registrationsByStatus: statusCounts,
      registrationTimeline: timelineRows.map((row) => ({
        date: new Date(row.date).toISOString().split('T')[0],
        count: Number(row.count),
      })),
      checkInRate:
        totalRegistrations === 0
          ? 0
          : Math.round((checkedInRegistrations / totalRegistrations) * 100),
      espSyncedCount,
      espPendingCount: totalRegistrations - espSyncedCount,
      cfpSubmissionCount,
      scholarshipApplicationCount,
    };
  } catch (error) {
    log.error('getAnalyticsData error:', error);
    throw new Error('Failed to get analytics data');
  }
}
