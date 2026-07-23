/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { listPromotionSkillSummaries } from '@/lib/promotions';
import { getLinkedInConnectionState } from '@/lib/promotions/channels/linkedin/connection';
import { getMetaConnectionState } from '@/lib/promotions/channels/meta/connection';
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
  // packageJson + brief selected by default on AdAssetSet model.

  const skillSummaries = listPromotionSkillSummaries();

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

  const metaCampaigns = await prisma.metaAdCampaign.findMany({
    where: { eventId: event.id },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      id: true,
      assetSetId: true,
      metaCampaignId: true,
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

  let metaState = null;
  try {
    metaState = await getMetaConnectionState();
  } catch {
    metaState = {
      channel: 'meta' as const,
      configured: false,
      connected: false,
      status: 'error' as const,
      statusDetail: 'Could not load Meta connection state.',
      accountLabel: null,
      missingEnv: [],
    };
  }

  const linkedInFlash =
    typeof sp.linkedin === 'string' ? sp.linkedin : undefined;
  const linkedInMessage =
    typeof sp.linkedin_message === 'string' ? sp.linkedin_message : undefined;
  const metaFlash = typeof sp.meta === 'string' ? sp.meta : undefined;
  const metaMessage =
    typeof sp.meta_message === 'string' ? sp.meta_message : undefined;

  return (
    <PromotionsClient
      event={{
        id: event.id,
        name: event.name,
        slug: event.slug,
        cfpOpen: event.cfpOpen,
        ticketSaleOpen: event.ticketSaleOpen,
      }}
      skills={skillSummaries}
      assetSets={assetSets.map((set) => ({
        id: set.id,
        intent: set.intent,
        landingTarget: set.landingTarget,
        channelHint: set.channelHint,
        copySource: set.copySource,
        status: set.status,
        brief: set.brief,
        utmSource: set.utmSource,
        utmMedium: set.utmMedium,
        utmCampaign: set.utmCampaign,
        createdAt: set.createdAt.toISOString(),
        skillId:
          typeof set.packageJson === 'object' &&
          set.packageJson !== null &&
          (set.packageJson as { kind?: string; skillId?: string }).kind ===
            'skill-asset-pack'
            ? (set.packageJson as { skillId?: string }).skillId ?? null
            : set.brief?.match(/^\[skill:([^\]]+)\]/)?.[1] ?? null,
        skillName:
          typeof set.packageJson === 'object' &&
          set.packageJson !== null &&
          (set.packageJson as { kind?: string; skillName?: string }).kind ===
            'skill-asset-pack'
            ? (set.packageJson as { skillName?: string }).skillName ?? null
            : null,
        targeting:
          typeof set.packageJson === 'object' &&
          set.packageJson !== null &&
          (set.packageJson as { kind?: string; targeting?: unknown }).kind ===
            'skill-asset-pack'
            ? ((set.packageJson as { targeting?: AssetSetTargeting })
                .targeting ?? null)
            : null,
        schedule:
          typeof set.packageJson === 'object' &&
          set.packageJson !== null &&
          (set.packageJson as { kind?: string; schedule?: unknown }).kind ===
            'skill-asset-pack'
            ? ((set.packageJson as { schedule?: AssetSetSchedule }).schedule ??
              null)
            : null,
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
      metaState={metaState}
      metaCampaigns={metaCampaigns.map((c) => ({
        id: c.id,
        assetSetId: c.assetSetId,
        metaCampaignId: c.metaCampaignId,
        name: c.name,
        status: c.status,
        landingUrl: c.landingUrl,
        dailyBudgetAmount: c.dailyBudgetAmount,
        createdAt: c.createdAt.toISOString(),
        lastError: c.lastError,
      }))}
      metaFlash={metaFlash}
      metaMessage={metaMessage}
    />
  );
}

type AssetSetTargeting = {
  channelHint: string;
  audienceSummary: string;
  interests: string[];
  geo?: string[];
  ageRange?: { min: number; max: number };
  exclusions?: string[];
  notes?: string;
};

type AssetSetSchedule = {
  startAt: string;
  endAt: string;
  timezone: string;
  phases?: Array<{
    name: string;
    startAt: string;
    endAt: string;
    note?: string;
  }>;
  rationale: string;
};
