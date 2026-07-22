/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getEventPnl } from '@/lib/services/expenses';
import { getRevenueDashboard } from '@/lib/services/revenue-dashboard';
import { notFound } from 'next/navigation';
import AnalyticsDashboard from './analytics-dashboard';
import type { AnalyticsData, AnalyticsPnlSummary } from './actions';

interface AnalyticsPageProps {
  params: Promise<{ slug: string }>;
}

/** Page-local P&L summary — same math as getAnalyticsPnlSummary, without requireAdmin. */
async function loadPnlSummary(eventId: string): Promise<AnalyticsPnlSummary> {
  const [pnl, revenue] = await Promise.all([
    getEventPnl(eventId),
    getRevenueDashboard(eventId),
  ]);
  const revenueTargetCents = revenue.totals.targetCents;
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

/** Page-local analytics KPIs so demo read-only visitors never hit requireAdmin actions. */
async function loadAnalyticsData(eventId: string): Promise<AnalyticsData> {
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

  const statusCounts: Record<string, number> = {};
  const ticketTypeCounts: Record<string, number> = {};
  const timelineMap = new Map<string, number>();

  for (const reg of registrations) {
    statusCounts[reg.status] = (statusCounts[reg.status] || 0) + 1;
    const ticketName = reg.ticketType.name;
    ticketTypeCounts[ticketName] = (ticketTypeCounts[ticketName] || 0) + 1;
    const dateStr = reg.createdAt.toISOString().split('T')[0];
    timelineMap.set(dateStr, (timelineMap.get(dateStr) || 0) + 1);
  }

  const totalRegistrations = registrations.length;
  const checkedInRegistrations = statusCounts['CHECKED_IN'] || 0;

  return {
    totalRegistrations,
    confirmedRegistrations: statusCounts['CONFIRMED'] || 0,
    checkedInRegistrations,
    cancelledRegistrations: statusCounts['CANCELLED'] || 0,
    registrationsByTicketType: ticketTypeCounts,
    registrationsByStatus: statusCounts,
    registrationTimeline: Array.from(timelineMap.entries())
      .sort(([dateA], [dateB]) => dateA.localeCompare(dateB))
      .map(([date, count]) => ({ date, count })),
    checkInRate:
      totalRegistrations === 0
        ? 0
        : Math.round((checkedInRegistrations / totalRegistrations) * 100),
    espSyncedCount: registrations.filter((r) => r.espSynced).length,
    espPendingCount: totalRegistrations - registrations.filter((r) => r.espSynced).length,
    cfpSubmissionCount,
    scholarshipApplicationCount,
  };
}

export default async function AnalyticsPage({ params }: AnalyticsPageProps) {
  const { slug } = await params;
  const access = await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
      endDate: true,
      registrations: {
        select: { status: true, createdAt: true, ticketType: { select: { name: true } } },
      },
    },
  });

  if (!event) {
    notFound();
  }

  // Server-fetch KPIs + P&L so the page paints for both admins and demo
  // visitors without calling requireAdmin-gated server actions (#272 + demo).
  const [pnl, initialAnalytics] = await Promise.all([
    loadPnlSummary(event.id),
    loadAnalyticsData(event.id),
  ]);

  return (
    <div className="min-h-screen bg-gray-900 text-white">
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <header className="mb-8">
          <p className="text-sm font-medium text-gray-400">{event.name}</p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight">Analytics</h1>
          <p className="mt-2 text-sm text-gray-400">
            Registration trends, check-in rate, and budget snapshot.
          </p>
        </header>
        <AnalyticsDashboard
          event={event}
          pnl={pnl}
          initialAnalytics={initialAnalytics}
          readOnly={access.readOnly}
        />
      </div>
    </div>
  );
}
