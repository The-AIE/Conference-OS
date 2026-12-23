/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import type { Prisma } from '@prisma/client';
import { isMediaRegistrationStatus } from '@/lib/media-registration';
import { getTicketInventoryCounts } from '@/app/(public)/events/[eventSlug]/register/inventory';
import MediaManagementClient from './media-client';

interface MediaPageProps {
  params: Promise<{
    slug: string;
  }>;
  searchParams: Promise<{
    status?: string;
    sort?: string;
    page?: string;
  }>;
}

/**
 * Require platform-admin access before reading applicant email and narrative personal data. The
 * phase-1 requireEventPermission ignores the action and event reference and delegates to
 * requireAdmin, so event organizers and demo preview do not satisfy this gate.
 */
export default async function MediaRegistrationsPage({
  params,
  searchParams,
}: MediaPageProps) {
  const { slug } = await params;
  await requireEventPermission('event:manage', { eventSlug: slug });
  const { status, sort, page } = await searchParams;

  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      pressKitBoilerplate: true,
      mediaResourceFiles: {
        orderBy: { uploadedAt: 'desc' },
        select: {
          id: true,
          url: true,
          filename: true,
          kind: true,
          isPublished: true,
          uploadedAt: true,
        },
      },
    },
  });

  if (!event) {
    notFound();
  }

  // Validate status against the enum before building Prisma filters so unrecognized query strings
  // cannot cause a database error.
  const statusFilter =
    status && isMediaRegistrationStatus(status) ? status : 'ALL';
  // Validate sort against the exact media-client.tsx option values before passing it to the
  // controlled select. Prisma independently falls back to createdAt for unknown fields, but that
  // fallback cannot prevent an unmatched client option.
  const MEDIA_SORT_OPTIONS = new Set([
    'createdAt_desc',
    'createdAt_asc',
    'firstName_asc',
    'firstName_desc',
    'outlet_asc',
  ]);
  const sortBy =
    sort && MEDIA_SORT_OPTIONS.has(sort) ? sort : 'createdAt_desc';
  const pageSize = 20;
  const requestedPage = Math.max(1, parseInt(page || '1', 10) || 1);

  // Keep free-text applicant search in a POST server action so emails never enter page URLs, history,
  // or request telemetry. Server rendering handles only status, sort, and page filters.
  const where: Prisma.MediaRegistrationWhereInput = { eventId: event.id };

  if (statusFilter !== 'ALL') {
    where.status = statusFilter;
  }

  const totalCount = await prisma.mediaRegistration.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  // Clamp an out-of-range page to the last available page instead of presenting an unexplained empty
  // result.
  const pageNum = Math.min(requestedPage, totalPages);

  const [sortField, sortDir] = sortBy.split('_');
  const allowedSort = new Set([
    'createdAt',
    'firstName',
    'lastName',
    'outlet',
    'status',
  ]);
  const field = allowedSort.has(sortField) ? sortField : 'createdAt';
  const orderBy: Prisma.MediaRegistrationOrderByWithRelationInput = {
    [field]: sortDir === 'asc' ? 'asc' : 'desc',
  } as Prisma.MediaRegistrationOrderByWithRelationInput;

  const applications = await prisma.mediaRegistration.findMany({
    where,
    orderBy,
    skip: (pageNum - 1) * pageSize,
    take: pageSize,
  });

  // Compute all status tiles with one event-scoped groupBy query to avoid four separate round trips.
  const statusCounts = await prisma.mediaRegistration.groupBy({
    by: ['status'],
    where: { eventId: event.id },
    _count: { _all: true },
  });
  const countFor = (s: 'SUBMITTED' | 'APPROVED' | 'DENIED') =>
    statusCounts.find((row) => row.status === s)?._count._all ?? 0;
  const totalApplications = statusCounts.reduce(
    (sum, row) => sum + row._count._all,
    0
  );

  // Allow approval tickets only from zero-price comped types. Compute availability with the shared
  // occupied-inventory count.
  const ticketTypeRows = await prisma.ticketType.findMany({
    where: { eventId: event.id, isComped: true, price: 0 },
    select: { id: true, name: true, quantity: true },
    orderBy: { name: 'asc' },
  });
  const inventory = await getTicketInventoryCounts(ticketTypeRows, {
    eventId: event.id,
  });
  const ticketTypes = ticketTypeRows.map((t) => ({
    id: t.id,
    name: t.name,
    quantity: t.quantity,
    available: inventory.get(t.id)?.remaining ?? t.quantity,
  }));

  return (
    <MediaManagementClient
      eventId={event.id}
      eventName={event.name}
      eventSlug={event.slug}
      applications={applications}
      totalCount={totalCount}
      pageSize={pageSize}
      currentPage={pageNum}
      stats={{
        submitted: countFor('SUBMITTED'),
        approved: countFor('APPROVED'),
        denied: countFor('DENIED'),
        total: totalApplications,
      }}
      currentFilters={{
        status: statusFilter,
        sort: sortBy,
      }}
      pressKitBoilerplate={event.pressKitBoilerplate ?? null}
      pressKitFiles={event.mediaResourceFiles ?? []}
      ticketTypes={ticketTypes}
    />
  );
}
