/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import type { Prisma, ScholarshipCategory, ScholarshipStatus } from '@prisma/client';
import ScholarshipManagementClient from './scholarships-client';

interface ScholarshipsPageProps {
  params: Promise<{
    slug: string;
  }>;
  searchParams: Promise<{
    status?: string;
    category?: string;
    sort?: string;
    page?: string;
  }>;
}

export default async function ScholarshipsPage({
  params,
  searchParams,
}: ScholarshipsPageProps) {
  const { slug } = await params;
  const { status, category, sort, page } = await searchParams;
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true },
  });

  if (!event) {
    notFound();
  }

  // Get filter values
  const statusFilter = status || 'ALL';
  const categoryFilter = category || 'ALL';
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
      currentFilters={{
        status: statusFilter,
        category: categoryFilter,
        sort: sortBy,
      }}
    />
  );
}
