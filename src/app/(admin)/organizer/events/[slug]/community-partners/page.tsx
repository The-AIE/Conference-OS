/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { listCommunityPartners } from '@/lib/community-partners';
import {
  getPartnerPagePaths,
  listLinkableDiscountCodes,
  loadPartnerDiscountCodeViews,
} from '@/lib/partner-discount-code-server';
import { MASKED_DISCOUNT_CODE } from '@/lib/partner-discount-code';
import { getCompTicketUsageByEvent } from '@/lib/services/sponsorship-read';
import CommunityPartnersManager from './community-partners-manager';
import type { PartnerPassesView } from './partner-manage-panel';

interface CommunityPartnersPageProps {
  params: Promise<{ slug: string }>;
}

export default async function CommunityPartnersPage({
  params,
}: CommunityPartnersPageProps) {
  const { slug } = await params;
  const access = await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });

  if (!event) {
    notFound();
  }

  const partners = await listCommunityPartners(event.id);
  const discountCodes = access.mode === 'demo'
    ? [
        ...new Set(
          partners
            .map((partner) => partner.discountCodeId)
            .filter((id): id is string => Boolean(id))
        ),
      ].map((id) => ({
        id,
        code: MASKED_DISCOUNT_CODE,
        discountPercent: null,
        discountAmount: null,
      }))
    : await listLinkableDiscountCodes(event.id);

  // Sponsor-style data for each partner's listing record.
  const eventSponsorIds = partners
    .map((p) => p.eventSponsorId)
    .filter((id): id is string => Boolean(id));
  const [listingRows, usageBySponsor, pathMap] = await Promise.all([
    prisma.eventSponsor.findMany({
      where: { eventId: event.id, id: { in: eventSponsorIds } },
      select: { id: true, customBenefits: true },
    }),
    getCompTicketUsageByEvent(event.id),
    getPartnerPagePaths(event.id, event.slug),
  ]);
  const pagePaths = Object.fromEntries(pathMap);
  // Demo viewers never get real code strings or usage, same as discountCodes above.
  const codes =
    access.mode === 'demo'
      ? {}
      : Object.fromEntries(await loadPartnerDiscountCodeViews(event.id, listingRows));
  const passes: Record<string, PartnerPassesView> = {};
  for (const id of eventSponsorIds) {
    const usage = usageBySponsor.get(id);
    if (!usage) continue;
    passes[id] = {
      allotment: usage.allotment,
      claimed: usage.claimed,
      used: usage.used,
      remaining: usage.remaining,
      tierTicketsIncluded: usage.tierTicketsIncluded,
      overrideAllotment: usage.overrideAllotment,
    };
  }

  return (
    <CommunityPartnersManager
      eventId={event.id}
      slug={event.slug}
      eventName={event.name}
      partners={partners}
      discountCodes={discountCodes}
      codes={codes}
      passes={passes}
      pagePaths={pagePaths}
    />
  );
}
