/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { PromotionsClient } from './promotions-client';

interface PromotionsPageProps {
  params: Promise<{ slug: string }>;
}

export default async function PromotionsPage({ params }: PromotionsPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
      endDate: true,
      cfpOpen: true,
      ticketSaleOpen: true,
    },
  });
  if (!event) notFound();

  const assetSets = await prisma.adAssetSet.findMany({
    where: { eventId: event.id },
    orderBy: { createdAt: 'desc' },
    take: 30,
    include: {
      variants: {
        orderBy: { variantIndex: 'asc' },
        select: {
          id: true,
          variantIndex: true,
          headline: true,
          body: true,
          cta: true,
          imageUrl: true,
          imageProvider: true,
          landingUrl: true,
          utmSource: true,
          utmMedium: true,
          utmCampaign: true,
          utmContent: true,
        },
      },
    },
  });

  return (
    <PromotionsClient
      event={{
        id: event.id,
        name: event.name,
        slug: event.slug,
        cfpOpen: event.cfpOpen,
        ticketSaleOpen: event.ticketSaleOpen,
      }}
      assetSets={assetSets.map((set) => ({
        id: set.id,
        intent: set.intent,
        landingTarget: set.landingTarget,
        channelHint: set.channelHint,
        copySource: set.copySource,
        status: set.status,
        utmSource: set.utmSource,
        utmMedium: set.utmMedium,
        utmCampaign: set.utmCampaign,
        createdAt: set.createdAt.toISOString(),
        variants: set.variants.map((v) => ({
          id: v.id,
          variantIndex: v.variantIndex,
          headline: v.headline,
          body: v.body,
          cta: v.cta,
          imageUrl: v.imageUrl,
          imageProvider: v.imageProvider,
          landingUrl: v.landingUrl,
          utmSource: v.utmSource,
          utmMedium: v.utmMedium,
          utmCampaign: v.utmCampaign,
          utmContent: v.utmContent,
        })),
      }))}
    />
  );
}
