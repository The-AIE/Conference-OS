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
import { isMediaPartnerApplicationStatus } from '@/lib/media-partner-application';
import { ensureMediaPartnerTiers } from '@/lib/media-partner-tiers';
import MediaPartnersClient from './media-partners-client';

interface MediaPartnersPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{
    status?: string;
    sort?: string;
    page?: string;
  }>;
}

export default async function MediaPartnersPage({
  params,
  searchParams,
}: MediaPartnersPageProps) {
  const { slug } = await params;
  await requireAdmin();
  const { status, sort, page } = await searchParams;

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true, slug: true },
  });

  if (!event) {
    notFound();
  }

  await ensureMediaPartnerTiers(event.id);

  const statusFilter =
    status && isMediaPartnerApplicationStatus(status) ? status : 'ALL';
  const SORT_OPTIONS = new Set([
    'createdAt_desc',
    'createdAt_asc',
    'orgName_asc',
    'orgName_desc',
  ]);
  const sortBy =
    sort && SORT_OPTIONS.has(sort) ? sort : 'createdAt_desc';
  const pageSize = 20;
  const requestedPage = Math.max(1, parseInt(page || '1', 10) || 1);

  const where: Prisma.MediaPartnerApplicationWhereInput = {
    eventId: event.id,
  };
  if (statusFilter !== 'ALL') {
    where.status = statusFilter;
  }

  const totalCount = await prisma.mediaPartnerApplication.count({ where });
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const pageNum = Math.min(requestedPage, totalPages);

  const [sortField, sortDir] = sortBy.split('_');
  const allowedSort = new Set(['createdAt', 'orgName', 'status']);
  const field = allowedSort.has(sortField) ? sortField : 'createdAt';
  const orderBy: Prisma.MediaPartnerApplicationOrderByWithRelationInput = {
    [field]: sortDir === 'asc' ? 'asc' : 'desc',
  } as Prisma.MediaPartnerApplicationOrderByWithRelationInput;

  const applications = await prisma.mediaPartnerApplication.findMany({
    where,
    orderBy,
    skip: (pageNum - 1) * pageSize,
    take: pageSize,
    include: {
      tier: { select: { id: true, name: true } },
    },
  });

  const mediaTiers = await prisma.sponsorTier.findMany({
    where: { eventId: event.id, kind: 'MEDIA' },
    orderBy: { displayOrder: 'asc' },
    select: {
      id: true,
      name: true,
      description: true,
      benefitItems: {
        orderBy: { displayOrder: 'asc' },
        select: { id: true, name: true, quantity: true },
      },
    },
  });

  return (
    <MediaPartnersClient
      eventId={event.id}
      eventSlug={event.slug}
      eventName={event.name}
      applications={applications.map((a) => ({
        id: a.id,
        orgName: a.orgName,
        website: a.website,
        logoUrl: a.logoUrl,
        description: a.description,
        contactName: a.contactName,
        contactEmail: a.contactEmail,
        status: a.status,
        reviewNotes: a.reviewNotes,
        eventSponsorId: a.eventSponsorId,
        createdAt: a.createdAt.toISOString(),
        tierName: a.tier.name,
        ctaTitle: a.ctaTitle,
        ctaUrl: a.ctaUrl,
        ctaLabel: a.ctaLabel,
      }))}
      totalCount={totalCount}
      currentPage={pageNum}
      totalPages={totalPages}
      currentFilters={{ status: statusFilter, sort: sortBy }}
      mediaTiers={mediaTiers}
    />
  );
}
