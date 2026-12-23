/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  getSponsorshipInventory,
  getCompTicketUsageByEvent,
} from '@/lib/services/sponsorship-read';
import { notFound } from 'next/navigation';
import { isRetiredPartnerTombstoneEmail } from '@/lib/community-partners-core';
import SponsorshipManager from './sponsorship-manager';

interface SponsorshipPageProps {
  params: Promise<{ slug: string }>;
}

export default async function SponsorshipPage({ params }: SponsorshipPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    include: {
      sponsorTiers: {
        orderBy: { displayOrder: 'asc' },
        include: {
          benefitItems: { orderBy: { displayOrder: 'asc' } },
          _count: { select: { eventSponsors: true } },
        },
      },
      sponsorAddOns: {
        orderBy: { displayOrder: 'asc' },
        include: {
          purchases: {
            include: { eventSponsor: { include: { sponsor: true } } },
          },
        },
      },
      boothSpaces: {
        orderBy: [{ sizeLabel: 'asc' }, { boothNumber: 'asc' }],
        include: { eventSponsor: { include: { sponsor: true } } },
      },
      sponsors: {
        orderBy: { createdAt: 'asc' },
        include: {
          sponsor: {
            include: {
              contacts: {
                orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
              },
            },
          },
          tier: { include: { benefitItems: { orderBy: { displayOrder: 'asc' } } } },
          benefitStatuses: true,
          addOns: { include: { addOn: true } },
          booths: true,
          virtualBooth: { include: { offers: true, assets: true } },
        },
      },
    },
  });

  if (!event) {
    notFound();
  }

  const visibleSponsors = event.sponsors.filter(
    (row) => !isRetiredPartnerTombstoneEmail(row.sponsor.contactEmail),
  );
  const visibleCountByTier = new Map<string, number>();
  for (const row of visibleSponsors) {
    visibleCountByTier.set(row.tierId, (visibleCountByTier.get(row.tierId) ?? 0) + 1);
  }
  const tiers = event.sponsorTiers.map((tier) => ({
    ...tier,
    _count: { eventSponsors: visibleCountByTier.get(tier.id) ?? 0 },
  }));

  const [inventory, compUsageMap, ticketTypes] = await Promise.all([
    getSponsorshipInventory(event.id),
    getCompTicketUsageByEvent(event.id),
    prisma.ticketType.findMany({
      where: { eventId: event.id },
      orderBy: [{ price: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, isComped: true, price: true },
    }),
  ]);

  const compUsage: Record<
    string,
    {
      allotment: number;
      claimed: number;
      open: number;
      remaining: number;
      used: number;
      summaryLabel: string;
      tierTicketsIncluded: number;
      overrideAllotment: number | null;
    }
  > = {};
  for (const [id, usage] of compUsageMap) {
    compUsage[id] = {
      allotment: usage.allotment,
      claimed: usage.claimed,
      open: usage.open,
      remaining: usage.remaining,
      used: usage.used,
      summaryLabel: usage.summaryLabel,
      tierTicketsIncluded: usage.tierTicketsIncluded,
      overrideAllotment: usage.overrideAllotment,
    };
  }

  return (
    <SponsorshipManager
      eventId={event.id}
      slug={event.slug}
      tiers={tiers}
      addOns={event.sponsorAddOns}
      booths={event.boothSpaces}
      eventSponsors={visibleSponsors}
      inventoryItems={inventory.items}
      inventoryKpis={inventory.kpis}
      showProspectusAvailability={event.showProspectusAvailability === true}
      compUsageBySponsor={compUsage}
      ticketTypes={ticketTypes}
    />
  );
}
