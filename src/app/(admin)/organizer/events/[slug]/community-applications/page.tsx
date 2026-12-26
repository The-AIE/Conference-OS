/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import {
  getApplicationForReview, listApplicationsForReview, parseApplicationPage, parseApplicationStatusFilter,
  safeApplicationWebsite,
  type ApplicationForReview,
} from '@/lib/community-partner-application-review';
import { prisma } from '@/lib/db';
import { requireEventScopedPageAccess } from '@/lib/event-member';
import CommunityApplicationsClient, { type ApplicationRow } from './community-applications-client';

interface PageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ status?: string | string[]; application?: string | string[]; page?: string | string[] }>;
}

function toRow(application: ApplicationForReview): ApplicationRow {
  return {
    id: application.id,
    groupName: application.groupName,
    website: application.website,
    websiteHref: safeApplicationWebsite(application.website),
    description: application.description,
    status: application.status,
    createdAt: application.createdAt.toISOString(),
    reviewedAt: application.reviewedAt?.toISOString() ?? null,
    organizers: application.organizers,
  };
}

export default async function CommunityApplicationsPage({ params, searchParams }: PageProps) {
  const { slug } = await params;
  const query = await searchParams;
  const event = await prisma.event.findUnique({
    where: { slug }, select: { id: true, slug: true, name: true, demoMode: true },
  });
  if (!event) notFound();

  // This page does no account linking of its own. The enclosing event workspace layout runs the
  // default access check, which may still link an address-matched membership.
  const access = await requireEventScopedPageAccess(
    slug, event.id, 'event:manage', 'event:manage', { linkIdentity: false },
  );
  const status = parseApplicationStatusFilter(query.status);
  // Demo visitors pass the page gate read-only but hold no event:manage, so this returns nothing for them.
  const listed = await listApplicationsForReview({
    eventId: event.id, status, page: parseApplicationPage(query.page),
  });

  let selected: ApplicationRow | null = null;
  let selectedMissing = false;
  if (listed.ok && typeof query.application === 'string' && query.application) {
    const found = await getApplicationForReview({ eventId: event.id, applicationId: query.application });
    if (found.ok) selected = toRow(found.application);
    else selectedMissing = true;
  }

  return (
    <CommunityApplicationsClient
      eventId={event.id}
      eventSlug={event.slug}
      eventName={event.name}
      status={status}
      visible={listed.ok}
      canDecide={listed.ok && !access.readOnly && event.demoMode !== true}
      demoMode={event.demoMode === true}
      applications={listed.ok ? listed.applications.map(toRow) : []}
      counts={listed.ok ? listed.counts : { PENDING: 0, APPROVED: 0, DECLINED: 0 }}
      page={listed.ok ? listed.page : 1}
      pageCount={listed.ok ? listed.pageCount : 1}
      selected={selected}
      selectedMissing={selectedMissing}
    />
  );
}
