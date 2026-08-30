/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdmin } from '@/lib/auth';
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
 * Organizer/admin only — no demo-mode carve-out (#791 round 2, BLOCKER).
 * This queue exposes applicant email + narrative PII (#95 spirit); the
 * previous `requireAdminOrDemoEvent(slug)` gate admits any visitor holding
 * a client-writable demo-mode session cookie whenever `Event.demoMode` is
 * true, which would leak that PII the moment a real event with real
 * applicants is later flipped into demo mode. Mutations already used
 * `requireAdmin` (see actions.ts) — this page now matches that gate exactly.
 */
export default async function MediaRegistrationsPage({
  params,
  searchParams,
}: MediaPageProps) {
  const { slug } = await params;
  await requireAdmin();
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

  // Validate against the known enum instead of casting a raw query-string
  // value straight into the Prisma where clause — an unrecognized `?status=`
  // used to reach Prisma directly and 500 (#791 round 2 MEDIUM finding).
  const statusFilter =
    status && isMediaRegistrationStatus(status) ? status : 'ALL';
  // `status` was validated this way already; `sort` wasn't (Devin review
  // finding) — the Prisma query below independently falls back to
  // `createdAt` for an unknown sort *field*, but the raw string still
  // reached the client's `<select value={currentFilters.sort}>`, so an
  // arbitrary `?sort=bogus` rendered a controlled select with no matching
  // option. Validate against the exact set the client's `<option>` values
  // offer (media-client.tsx) before it ever reaches the client.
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

  // Free-text search (name/email/outlet/role) has moved to a client-side,
  // POST-based server action (`searchMediaRegistrations` in actions.ts) so
  // an applicant's email address searched by an organizer never lands in
  // this page's URL / browser history / request telemetry (#791 round 2
  // HIGH finding). This server render only ever answers the unfiltered
  // (by search) status/sort/page combination.
  const where: Prisma.MediaRegistrationWhereInput = { eventId: event.id };

  if (statusFilter !== 'ALL') {
    where.status = statusFilter;
  }

  const totalCount = await prisma.mediaRegistration.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  // Clamp instead of silently returning an empty page with no signal for an
  // out-of-range `?page=` (#791 round 2 MEDIUM finding).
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

  // Status-count tiles: 4 counts sharing the same `eventId` scan. Grouping
  // them into one `groupBy` (plus the separate unfiltered totalApplications,
  // which is really just the sum) trades 4 round-trips for 1 — a low-risk
  // consolidation (#791 round 2 MEDIUM finding); the full search-performance
  // rework (trigram/GIN index) is deferred, see DONE-REPORT.md.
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

  // #792: only $0 / isComped ticket types are valid approval pools.
  // Remaining uses the same occupied-inventory count as ticketing.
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
