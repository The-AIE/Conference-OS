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
  loadPartnerDiscountCodeDetails,
  type PartnerDiscountCodeDetail,
} from '@/lib/partner-discount-code-server';
import {
  isPartnerDiscountCodePublished,
  MASKED_DISCOUNT_CODE,
  type PartnerDiscountCodeView,
} from '@/lib/partner-discount-code';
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

  // Sponsor-style data for each partner's listing record. Demo viewers get no
  // customBenefits read, no code strings or usage, and pass counts at the
  // level default only, matching the portal's demo preview.
  const demo = access.mode === 'demo';
  const eventSponsorIds = partners
    .map((p) => p.eventSponsorId)
    .filter((id): id is string => Boolean(id));
  const [listingRows, usageBySponsor, pathMap] = await Promise.all([
    demo
      ? Promise.resolve([])
      : prisma.eventSponsor.findMany({
          where: { eventId: event.id, id: { in: eventSponsorIds } },
          select: { id: true, customBenefits: true, publishCodeOnPartnerPage: true },
        }),
    getCompTicketUsageByEvent(event.id),
    getPartnerPagePaths(event.id, event.slug),
  ]);
  const pagePaths = Object.fromEntries(pathMap);
  const details = demo
    ? new Map<string, PartnerDiscountCodeDetail>()
    : await loadPartnerDiscountCodeDetails(event.id, listingRows);
  const codes: Record<string, PartnerDiscountCodeView> = {};
  const publishWarnings: Record<string, string[]> = {};
  for (const [id, detail] of details) {
    codes[id] = detail.view;
    publishWarnings[id] = detail.publishWarnings;
  }
  const publishCode: Record<string, boolean> = Object.fromEntries(
    listingRows.map((row) => [row.id, isPartnerDiscountCodePublished(row)])
  );
  const passes: Record<string, PartnerPassesView> = {};
  for (const id of eventSponsorIds) {
    const usage = usageBySponsor.get(id);
    if (!usage) continue;
    passes[id] = demo
      ? {
          allotment: usage.tierTicketsIncluded,
          claimed: 0,
          used: 0,
          remaining: usage.tierTicketsIncluded,
          tierTicketsIncluded: usage.tierTicketsIncluded,
          overrideAllotment: null,
        }
      : {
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
      publishCode={publishCode}
      publishWarnings={publishWarnings}
    />
  );
}
