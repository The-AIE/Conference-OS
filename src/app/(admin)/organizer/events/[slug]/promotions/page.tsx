/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getLinkedInConnectionState } from '@/lib/promotions/channels/linkedin/connection';
import { PromotionsClient } from './promotions-client';

interface PromotionsPageProps {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function PromotionsPage({
  params,
  searchParams,
}: PromotionsPageProps) {
  const { slug } = await params;
  const sp = searchParams ? await searchParams : {};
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

  const linkedInCampaigns = await prisma.linkedInAdCampaign.findMany({
    where: { eventId: event.id },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      id: true,
      assetSetId: true,
      linkedInCampaignId: true,
      name: true,
      status: true,
      landingUrl: true,
      dailyBudgetAmount: true,
      createdAt: true,
      lastError: true,
    },
  });

  let linkedInState = null;
  try {
    linkedInState = await getLinkedInConnectionState();
  } catch {
    linkedInState = {
      channel: 'linkedin' as const,
      configured: false,
      connected: false,
      status: 'error' as const,
      statusDetail: 'Could not load LinkedIn connection state.',
      accountLabel: null,
      missingEnv: [],
    };
  }

  const linkedInFlash =
    typeof sp.linkedin === 'string' ? sp.linkedin : undefined;
  const linkedInMessage =
    typeof sp.linkedin_message === 'string' ? sp.linkedin_message : undefined;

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
      linkedInState={linkedInState}
      linkedInCampaigns={linkedInCampaigns.map((c) => ({
        id: c.id,
        assetSetId: c.assetSetId,
        linkedInCampaignId: c.linkedInCampaignId,
        name: c.name,
        status: c.status,
        landingUrl: c.landingUrl,
        dailyBudgetAmount: c.dailyBudgetAmount,
        createdAt: c.createdAt.toISOString(),
        lastError: c.lastError,
      }))}
      linkedInFlash={linkedInFlash}
      linkedInMessage={linkedInMessage}
    />
  );
}
