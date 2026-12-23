/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import type { Prisma, ScholarshipCategory, ScholarshipStatus } from '@prisma/client';
import { getTicketInventoryCounts } from '@/app/(public)/events/[eventSlug]/register/inventory';
import { aggregateSelfIdField } from '@/lib/scholarship-self-id';
import { isScholarshipLocation } from '@/lib/scholarship-location';
import ScholarshipManagementClient from './scholarships-client';
import { readAffiliatePartnerPassBudget } from '@/lib/partner-pass-budget';

interface ScholarshipsPageProps {
  params: Promise<{
    slug: string;
  }>;
  searchParams: Promise<{
    status?: string;
    category?: string;
    location?: string;
    sort?: string;
    page?: string;
  }>;
}

export default async function ScholarshipsPage({
  params,
  searchParams,
}: ScholarshipsPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);
  const { status, category, location, sort, page } = await searchParams;
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true, scholarshipDenialDiscountPercent: true },
  });

  if (!event) {
    notFound();
  }

  // Get filter values
  const statusFilter = status || 'ALL';
  const categoryFilter = category || 'ALL';
  // Unknown codes fall back to ALL rather than filtering to nothing.
  const locationFilter = isScholarshipLocation(location) ? location : 'ALL';
  const sortBy = sort || 'createdAt_desc';
  const pageNum = parseInt(page || '1', 10);
  const pageSize = 20;

  // Build where clause
  const where: Prisma.ScholarshipApplicationWhereInput = { eventId: event.id };

  if (statusFilter !== 'ALL') {
    where.status = statusFilter as ScholarshipStatus;
  }

  if (categoryFilter !== 'ALL') {
    where.category = categoryFilter as ScholarshipCategory;
  }

  if (locationFilter !== 'ALL') {
    where.homeState = locationFilter;
  }

  // Get total count
  const totalCount = await prisma.scholarshipApplication.count({ where });

  // Parse sort
  const [sortField, sortDir] = sortBy.split('_');
  const orderBy: Prisma.ScholarshipApplicationOrderByWithRelationInput = {
    [sortField]: sortDir === 'desc' ? 'desc' : 'asc',
  } as Prisma.ScholarshipApplicationOrderByWithRelationInput;

  // Fetch applications
  const applications = await prisma.scholarshipApplication.findMany({
    where,
    orderBy,
    skip: (pageNum - 1) * pageSize,
    take: pageSize,
  });

  // Get statistics
  const stats = await Promise.all([
    prisma.scholarshipApplication.count({
      where: { eventId: event.id, status: 'PENDING' },
    }),
    prisma.scholarshipApplication.count({
      where: { eventId: event.id, status: 'APPROVED' },
    }),
    prisma.scholarshipApplication.count({
      where: { eventId: event.id, status: 'DENIED' },
    }),
    prisma.scholarshipApplication.count({
      where: { eventId: event.id },
    }),
  ]);

  const [pendingCount, approvedCount, deniedCount, totalApplications] = stats;

  // Ticket pools an approval can be granted against — a general ticket type,
  // a specific workshop's own ticket type, or a Day 2 pass are all just
  // TicketType rows, so this list covers all three uniformly.
  // Available uses the same occupied inventory as ticketing (sold + held
  // pending), not a raw registration count.
  const ticketTypeRows = await prisma.ticketType.findMany({
    where: { eventId: event.id },
    select: {
      id: true,
      name: true,
      quantity: true,
    },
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

  const affiliateOrgRows = await prisma.affiliateOrganization.findMany({
    where: { eventId: event.id },
    select: {
      id: true,
      name: true,
      quota: true,
    },
    orderBy: { name: 'asc' },
  });

  const affiliateOrganizations = await Promise.all(
    affiliateOrgRows.map(async (o) => {
      const usage = await readAffiliatePartnerPassBudget(prisma, {
        eventId: event.id,
        affiliateOrganizationId: o.id,
      });
      return {
        id: o.id,
        name: o.name,
        quota: usage.allotment,
        approvedCount: usage.used,
      };
    }),
  );

  // Aggregate optional self-ID and employment only for organizer reporting, using the full event set
  // so filters do not change the totals.
  const selfIdRows = await prisma.scholarshipApplication.findMany({
    where: { eventId: event.id },
    select: {
      selfIdGender: true,
      selfIdRaceEthnicity: true,
      selfIdDisability: true,
      employmentStatus: true,
    },
  });

  const selfIdReporting = {
    gender: aggregateSelfIdField(
      'selfIdGender',
      selfIdRows.map((r) => r.selfIdGender)
    ),
    raceEthnicity: aggregateSelfIdField(
      'selfIdRaceEthnicity',
      selfIdRows.map((r) => r.selfIdRaceEthnicity)
    ),
    disability: aggregateSelfIdField(
      'selfIdDisability',
      selfIdRows.map((r) => r.selfIdDisability)
    ),
    employment: aggregateSelfIdField(
      'employmentStatus',
      selfIdRows.map((r) => r.employmentStatus)
    ),
  };

  return (
    <ScholarshipManagementClient
      eventId={event.id}
      eventName={event.name}
      applications={applications}
      totalCount={totalCount}
      pageSize={pageSize}
      currentPage={pageNum}
      stats={{
        pending: pendingCount,
        approved: approvedCount,
        denied: deniedCount,
        total: totalApplications,
      }}
      selfIdReporting={selfIdReporting}
      currentFilters={{
        status: statusFilter,
        category: categoryFilter,
        location: locationFilter,
        sort: sortBy,
      }}
      ticketTypes={ticketTypes}
      affiliateOrganizations={affiliateOrganizations}
      scholarshipDenialDiscountPercent={event.scholarshipDenialDiscountPercent}
    />
  );
}
