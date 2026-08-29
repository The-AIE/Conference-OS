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
import { getGoogleAdsConnectionState } from '@/lib/promotions/channels/google/connection';
import { prepareConnectionStateForClient } from '@/lib/promotions/channels/connection-client-state';
import { resolveAdsChannelToggles } from '@/lib/site-integration-settings';
import { computePaidPromoRoi } from '@/lib/promotions/attribution-server';
import {
  formatCentsUsd,
  formatRoas,
} from '@/lib/promotions/attribution';
import { runCampaignLandingPageRollupWithClient } from '@/lib/marketing-attribution-report';
import { parseCampaignLandingSections } from '@/lib/campaign-landing-page';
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
      timezone: true,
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

  const googleAdsCampaigns = await prisma.googleAdsCampaign.findMany({
    where: { eventId: event.id },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      id: true,
      assetSetId: true,
      googleCampaignId: true,
      name: true,
      status: true,
      landingUrl: true,
      dailyBudgetAmount: true,
      createdAt: true,
      lastError: true,
      adGroups: {
        select: {
          id: true,
          googleAdGroupId: true,
          name: true,
          status: true,
          ads: {
            select: {
              id: true,
              googleAdId: true,
              headline: true,
              landingUrl: true,
              status: true,
              variantIndex: true,
            },
          },
        },
      },
    },
  });

  const adsToggles = await resolveAdsChannelToggles();

  let linkedInState = null;
  try {
    linkedInState = prepareConnectionStateForClient(
      await getLinkedInConnectionState(),
      adsToggles,
    );
  } catch {
    linkedInState = prepareConnectionStateForClient(
      {
        channel: 'linkedin' as const,
        configured: false,
        connected: false,
        status: 'error' as const,
        statusDetail: 'Could not load LinkedIn connection state.',
        accountLabel: null,
        missingEnv: [],
      },
      adsToggles,
    );
  }

  let metaState = null;
  try {
    metaState = prepareConnectionStateForClient(
      await getMetaConnectionState(),
      adsToggles,
    );
  } catch {
    metaState = prepareConnectionStateForClient(
      {
        channel: 'meta' as const,
        configured: false,
        connected: false,
        status: 'error' as const,
        statusDetail: 'Could not load Meta connection state.',
        accountLabel: null,
        missingEnv: [],
      },
      adsToggles,
    );
  }

  let googleAdsState = null;
  try {
    googleAdsState = prepareConnectionStateForClient(
      await getGoogleAdsConnectionState(),
      adsToggles,
    );
  } catch {
    googleAdsState = prepareConnectionStateForClient(
      {
        channel: 'google' as const,
        configured: false,
        connected: false,
        status: 'error' as const,
        statusDetail: 'Could not load Google Ads connection state.',
        accountLabel: null,
        missingEnv: [],
      },
      adsToggles,
    );
  }

  const linkedInFlash =
    typeof sp.linkedin === 'string' ? sp.linkedin : undefined;
  const linkedInMessage =
    typeof sp.linkedin_message === 'string' ? sp.linkedin_message : undefined;
  const metaFlash = typeof sp.meta === 'string' ? sp.meta : undefined;
  const metaMessage =
    typeof sp.meta_message === 'string' ? sp.meta_message : undefined;
  const googleAdsFlash =
    typeof sp.google_ads === 'string' ? sp.google_ads : undefined;
  const googleAdsMessage =
    typeof sp.google_ads_message === 'string'
      ? sp.google_ads_message
      : undefined;

  let attribution = {
    byChannel: [] as Array<{
      channel: string;
      spendCents: number;
      impressions: number;
      clicks: number;
      registrations: number;
      revenueCents: number;
      costPerRegistrationCents: number | null;
      roas: number | null;
      hasSpend: boolean;
      spendLabel: string;
      cprLabel: string;
      revenueLabel: string;
      roasLabel: string;
    }>,
    rows: [] as Array<{
      key: string;
      channel: string;
      source: string;
      medium: string;
      campaign: string;
      spendCents: number;
      registrations: number;
      costPerRegistrationCents: number | null;
      hasSpend: boolean;
      spendLabel: string;
      cprLabel: string;
      registrationsLabel: string;
    }>,
    campaignPages: [] as Array<{
      pageId: string;
      slug: string;
      title: string;
      utmCampaignDefault: string | null;
      registrations: number;
      clickIdRegistrations: number;
    }>,
    notes: [] as string[],
    totals: {
      spendCents: 0,
      registrations: 0,
      revenueCents: 0,
      costPerRegistrationCents: null as number | null,
      spendLabel: '—',
      cprLabel: '—',
      registrationsLabel: '0',
    },
  };

  const campaignPageRows = await prisma.campaignLandingPage.findMany({
    where: { eventId: event.id },
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      slug: true,
      title: true,
      audienceLabel: true,
      status: true,
      sections: true,
      utmCampaignDefault: true,
      adAssetSetId: true,
      updatedAt: true,
    },
  });

  try {
    const [roi, campaignPageRollup] = await Promise.all([
      computePaidPromoRoi({
        eventId: event.id,
        timezone: event.timezone || 'America/New_York',
        touch: 'last',
      }),
      runCampaignLandingPageRollupWithClient(prisma, {
        eventId: event.id,
        timezone: event.timezone || 'America/New_York',
        filters: {},
        lastTouch: true,
        eventSlug: event.slug,
      }),
    ]);
    attribution = {
      byChannel: roi.byChannel.map((row) => ({
        channel: row.channel,
        spendCents: row.spendCents,
        impressions: row.impressions,
        clicks: row.clicks,
        registrations: row.registrations,
        revenueCents: row.revenueCents,
        costPerRegistrationCents: row.costPerRegistrationCents,
        roas: row.roas,
        hasSpend: row.hasSpend,
        spendLabel: row.hasSpend ? formatCentsUsd(row.spendCents) : '—',
        cprLabel: row.hasSpend
          ? formatCentsUsd(row.costPerRegistrationCents)
          : '—',
        revenueLabel: formatCentsUsd(row.revenueCents),
        roasLabel: row.hasSpend ? formatRoas(row.roas) : '—',
      })),
      rows: roi.rows.slice(0, 12).map((row) => ({
        key: row.key,
        channel: row.channel,
        source: row.source,
        medium: row.medium,
        campaign: row.campaign,
        spendCents: row.spendCents,
        registrations: row.registrations,
        costPerRegistrationCents: row.costPerRegistrationCents,
        hasSpend: row.hasSpend,
        spendLabel: row.hasSpend ? formatCentsUsd(row.spendCents) : '—',
        cprLabel: row.hasSpend
          ? formatCentsUsd(row.costPerRegistrationCents)
          : '—',
        registrationsLabel: String(row.registrations),
      })),
      campaignPages: campaignPageRollup,
      notes: roi.notes,
      totals: {
        spendCents: roi.totals.spendCents,
        registrations: roi.totals.registrations,
        revenueCents: roi.totals.revenueCents,
        costPerRegistrationCents: roi.totals.costPerRegistrationCents,
        spendLabel:
          roi.totals.spendCents > 0
            ? formatCentsUsd(roi.totals.spendCents)
            : '—',
        cprLabel: formatCentsUsd(roi.totals.costPerRegistrationCents),
        registrationsLabel: String(roi.totals.registrations),
      },
    };
  } catch {
    attribution.notes = [
      'Could not load paid-promo attribution. Registrations may still be captured via UTMs.',
    ];
  }

  return (
    <PromotionsClient
      event={{
        id: event.id,
        name: event.name,
        slug: event.slug,
        cfpOpen: event.cfpOpen,
        ticketSaleOpen: event.ticketSaleOpen,
      }}
      adsToggles={{
        metaAdsEnabled: adsToggles.metaAdsEnabled,
        linkedInAdsEnabled: adsToggles.linkedInAdsEnabled,
        googleAdsEnabled: adsToggles.googleAdsEnabled,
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
      googleAdsState={googleAdsState}
      googleAdsCampaigns={googleAdsCampaigns.map((c) => ({
        id: c.id,
        assetSetId: c.assetSetId,
        googleCampaignId: c.googleCampaignId,
        name: c.name,
        status: c.status,
        landingUrl: c.landingUrl,
        dailyBudgetAmount: c.dailyBudgetAmount,
        createdAt: c.createdAt.toISOString(),
        lastError: c.lastError,
        adGroupCount: c.adGroups.length,
        adCount: c.adGroups.reduce((n, g) => n + g.ads.length, 0),
      }))}
      googleAdsFlash={googleAdsFlash}
      googleAdsMessage={googleAdsMessage}
      attribution={attribution}
      campaignPages={campaignPageRows.map((row) => ({
        id: row.id,
        slug: row.slug,
        title: row.title,
        audienceLabel: row.audienceLabel,
        status: row.status,
        utmCampaignDefault: row.utmCampaignDefault,
        adAssetSetId: row.adAssetSetId,
        sections: parseCampaignLandingSections(row.sections),
        updatedAt: row.updatedAt.toISOString(),
      }))}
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
