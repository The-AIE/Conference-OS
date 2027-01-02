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
import { listDeliveryProgress } from '@/lib/community-partner-invites/dispatch';
import { listCommunityPartners } from '@/lib/community-partners';
import { prisma } from '@/lib/db';
import { requireEventScopedPageAccess } from '@/lib/event-member';
import { listLinkableDiscountCodes } from '@/lib/partner-discount-code-server';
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

  // Opening the queue writes nothing, so an address-matched membership is not linked here
  // or by the enclosing workspace layout.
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

  // The choices for an approval are loaded only for a manager who has a pending application open.
  const canDecide = listed.ok && !access.readOnly && event.demoMode !== true;
  const deciding = canDecide && selected?.status === 'PENDING';
  const [partners, codes] = deciding
    ? await Promise.all([listCommunityPartners(event.id), listLinkableDiscountCodes(event.id)])
    : [[], []];

  // Invitation progress is shown only for an approved application a manager has open.
  const delivery = listed.ok && selected?.status === 'APPROVED'
    ? await listDeliveryProgress(event.id, selected.id)
    : [];

  return (
    <CommunityApplicationsClient
      eventId={event.id}
      eventSlug={event.slug}
      eventName={event.name}
      status={status}
      visible={listed.ok}
      canDecide={canDecide}
      partners={partners.map(partner => ({ eventSponsorId: partner.eventSponsorId, name: partner.name }))}
      codes={codes.map(code => ({
        id: code.id, code: code.code,
        linkedTo: partners.find(partner => partner.discountCodeId === code.id)?.name ?? null,
      }))}
      demoMode={event.demoMode === true}
      applications={listed.ok ? listed.applications.map(toRow) : []}
      counts={listed.ok ? listed.counts : { PENDING: 0, APPROVED: 0, DECLINED: 0 }}
      page={listed.ok ? listed.page : 1}
      pageCount={listed.ok ? listed.pageCount : 1}
      selected={selected}
      selectedMissing={selectedMissing}
      delivery={delivery}
    />
  );
}
