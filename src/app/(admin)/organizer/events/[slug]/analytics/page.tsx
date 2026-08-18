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
import { listLegalDocumentsForAdmin } from '@/lib/legal-documents-db';
import { toLegalDocumentStateInputs } from '@/lib/legal-documents';
import { buildOrganizerSuccessChecklist } from '@/lib/success-checklists';
import { SuccessChecklistPanel } from '@/components/success-checklist-panel';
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
  // #450: aggregate on the server — never load the full registration table.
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
      status: true,
      scheduleStatus: true,
      cfpOpen: true,
      cfpCloseDate: true,
    },
  });

  if (!event) {
    notFound();
  }

  // Server-fetch KPIs + P&L so the page paints for both admins and demo
  // visitors without calling requireAdmin-gated server actions (#272 + demo).
  // #73 organizer checklist counters share this round-trip.
  const [
    pnl,
    initialAnalytics,
    ticketTypeCount,
    cfpReviewerCount,
    cfpSubmissionCount,
    broadcastCount,
    checkInCount,
    eventReviewCount,
    legalDocumentRows,
  ] = await Promise.all([
    loadPnlSummary(event.id),
    loadAnalyticsData(event.id),
    prisma.ticketType.count({ where: { eventId: event.id } }),
    prisma.cfpReviewer.count({ where: { eventId: event.id } }),
    prisma.cfpSubmission.count({ where: { eventId: event.id } }),
    prisma.broadcast.count({ where: { eventId: event.id } }),
    prisma.registration.count({
      where: {
        eventId: event.id,
        OR: [
          { checkInAt: { not: null } },
          { status: 'CHECKED_IN' },
        ],
      },
    }),
    prisma.eventReview.count({ where: { eventId: event.id } }),
    listLegalDocumentsForAdmin(),
  ]);

  const successChecklist = buildOrganizerSuccessChecklist({
    eventSlug: event.slug,
    event: {
      status: event.status,
      scheduleStatus: event.scheduleStatus,
      cfpOpen: event.cfpOpen,
      cfpCloseDate: event.cfpCloseDate,
    },
    ticketTypeCount,
    cfpReviewerCount,
    cfpSubmissionCount,
    broadcastCount,
    checkInCount,
    eventReviewCount,
    legalDocuments: toLegalDocumentStateInputs(legalDocumentRows),
  });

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
        <div className="mb-8 text-gray-900">
          <SuccessChecklistPanel checklist={successChecklist} />
        </div>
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
