/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import type { ReviewStatus } from '@prisma/client';
import {
  ReviewsAdminClient,
  type AdminTestimonialRow,
} from './reviews-admin-client';

interface PageProps {
  searchParams?: Promise<{
    eventId?: string | string[];
    status?: string | string[];
    rating?: string | string[];
  }>;
}

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

export default async function OrganizerReviewsPage({ searchParams }: PageProps) {
  await requireAdmin();
  const params = await searchParams;
  const eventIdFilter = first(params?.eventId);
  const statusFilter = first(params?.status).toUpperCase();
  const ratingFilter = first(params?.rating);

  const statusWhere =
    statusFilter === 'PENDING' ||
    statusFilter === 'APPROVED' ||
    statusFilter === 'REJECTED'
      ? (statusFilter as ReviewStatus)
      : undefined;

  const ratingNum = ratingFilter ? Number(ratingFilter) : NaN;
  const ratingWhere =
    Number.isInteger(ratingNum) && ratingNum >= 1 && ratingNum <= 5
      ? ratingNum
      : undefined;

  const [rows, events] = await Promise.all([
    prisma.eventTestimonial.findMany({
      where: {
        ...(eventIdFilter ? { eventId: eventIdFilter } : {}),
        ...(statusWhere ? { status: statusWhere } : {}),
        ...(ratingWhere != null ? { rating: ratingWhere } : {}),
      },
      include: {
        event: {
          select: {
            id: true,
            name: true,
            slug: true,
            reviewIcon: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    }),
    prisma.event.findMany({
      select: { id: true, name: true, slug: true },
      orderBy: { startDate: 'desc' },
    }),
  ]);

  const clientRows: AdminTestimonialRow[] = rows.map((row) => ({
    id: row.id,
    authorName: row.authorName,
    authorRole: row.authorRole,
    authorTitle: row.authorTitle,
    quote: row.quote,
    rating: row.rating,
    status: row.status,
    isHighlighted: row.isHighlighted,
    createdAt: row.createdAt.toISOString(),
    eventId: row.event.id,
    eventName: row.event.name,
    eventSlug: row.event.slug,
    reviewIcon: row.event.reviewIcon,
  }));

  return (
    <ReviewsAdminClient
      rows={clientRows}
      events={events}
      initialFilters={{
        eventId: eventIdFilter || 'ALL',
        status: statusFilter || 'ALL',
        rating: ratingFilter || 'ALL',
      }}
    />
  );
}
