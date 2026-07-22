/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getRevenueDashboard } from '@/lib/services/revenue-dashboard';
import { notFound } from 'next/navigation';
import RevenueDashboardView from './revenue-dashboard';

interface RevenuePageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ asOf?: string }>;
}

/** Parse yyyy-mm-dd into an end-of-day UTC cutoff; invalid → undefined. */
function parseAsOf(value: string | undefined): Date | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T23:59:59.999Z`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export default async function RevenuePage({ params, searchParams }: RevenuePageProps) {
  const [{ slug }, { asOf: asOfRaw }] = await Promise.all([params, searchParams]);
  await requireAdminOrDemoEvent(slug);
  const asOf = parseAsOf(asOfRaw);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });

  if (!event) {
    notFound();
  }

  const dashboard = await getRevenueDashboard(event.id, asOf);

  return (
    <RevenueDashboardView
      eventId={event.id}
      slug={event.slug}
      dashboard={dashboard}
      asOf={asOf ? asOfRaw ?? null : null}
    />
  );
}
