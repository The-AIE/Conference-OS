/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import AnalyticsDashboard from './analytics-dashboard';
import { getAnalyticsPnlSummary } from './actions';

interface AnalyticsPageProps {
  params: Promise<{ slug: string }>;
}

export default async function AnalyticsPage({ params }: AnalyticsPageProps) {
  await requireAdmin();

  const { slug } = await params;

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

  // Budget/P&L card is server-fetched so the dashboard paints without a
  // second client round-trip (#272). Registration KPIs still hydrate client-side.
  const pnl = await getAnalyticsPnlSummary(event.id);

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
        <AnalyticsDashboard event={event} pnl={pnl} />
      </div>
    </div>
  );
}
