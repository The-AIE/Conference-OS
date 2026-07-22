/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getSponsorshipInventory } from '@/lib/services/sponsorship';
import { notFound } from 'next/navigation';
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
          sponsor: true,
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

  const inventory = await getSponsorshipInventory(event.id);

  return (
    <SponsorshipManager
      eventId={event.id}
      slug={event.slug}
      tiers={event.sponsorTiers}
      addOns={event.sponsorAddOns}
      booths={event.boothSpaces}
      eventSponsors={event.sponsors}
      inventoryItems={inventory.items}
      inventoryKpis={inventory.kpis}
      showProspectusAvailability={event.showProspectusAvailability === true}/>
  );
}
