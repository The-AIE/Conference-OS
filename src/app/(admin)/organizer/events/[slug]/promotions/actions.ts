'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidatePath } from 'next/cache';
import { getCurrentUser, requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  adPackageFromStoredJson,
  buildAdAssetPackage,
  clampVariantCount,
  generateAdCopy,
  generateAdCreative,
  getPromotionSkill,
  isCampaignIntent,
  isChannelHint,
  isLandingTarget,
  listPromotionSkillSummaries,
  runPromotionSkill,
  serializeAdAssetPackage,
  type AdAssetPackage,
  type AdCopyVariant,
  type AdCreativeAsset,
  type CampaignIntent,
  type ChannelHint,
  type LandingTarget,
  type SkillAssetPack,
  type SkillEventContext,
} from '@/lib/promotions';
import {
  AI_INPUT_MAX_CHARS,
  assertSafeFreeText,
  clampToMaxLength,
} from '@/lib/input-security';
import { hasRequiredUtm } from '@/lib/promotions/utm';
import { createLinkedInAdapter } from '@/lib/promotions/channels/linkedin/adapter';
import { getLinkedInConnectionState } from '@/lib/promotions/channels/linkedin/connection';
import { createMetaAdapter } from '@/lib/promotions/channels/meta/adapter';
import { getMetaConnectionState } from '@/lib/promotions/channels/meta/connection';
import { createGoogleAdsAdapter } from '@/lib/promotions/channels/google/adapter';
import { getGoogleAdsConnectionState } from '@/lib/promotions/channels/google/connection';
import type {
  AdChannelConnectionState,
  AdChannelId,
} from '@/lib/promotions/channels/types';
import {
  channelDisabledMessage,
  maskSensitiveIdsInText,
} from '@/lib/promotions/ads-channel-toggles';
import {
  AdsChannelToggleEspConflictError,
  isAdsChannelEnabledForSite,
  resolveAdsChannelToggles,
  setAdsChannelToggle,
  type AdsChannelToggles,
} from '@/lib/site-integration-settings';
import {
  computePaidPromoRoi,
  upsertSpendSnapshots,
} from '@/lib/promotions/attribution-server';
import { fetchAllChannelPerformance } from '@/lib/promotions/spend';
import type { ChannelRoiRow } from '@/lib/promotions/attribution';

const ADS_CHANNELS: readonly AdChannelId[] = ['meta', 'linkedin', 'google'];

function isAdChannelId(value: string): value is AdChannelId {
  return (ADS_CHANNELS as readonly string[]).includes(value);
}

/**
 * Organizer gate shared by promotions mutations: admin role + the event
 * slug/id pair must resolve. Never trusts a bare eventId from the client.
 */
async function requireOrganizerEventAccess(input: {
  eventId: string;
  slug: string;
}): Promise<
  | { ok: true; userId: string; event: { id: string; slug: string } }
  | { ok: false; error: string }
> {
  const userId = await requireAdmin().catch(() => null);
  if (!userId) {
    return { ok: false, error: 'Unauthorized' };
  }
  const event = await prisma.event.findFirst({
    where: { id: input.eventId, slug: input.slug },
    select: { id: true, slug: true },
  });
  if (!event) {
    return { ok: false, error: 'Event not found.' };
  }
  return { ok: true, userId, event };
}

export type SetAdsChannelToggleResult =
  | { success: true; toggles: AdsChannelToggles }
  | { success: false; error: string };

/**
 * Flip a deployment-wide paid-ad channel toggle (#1219).
 * Requires organizer access to the event context the UI is acting from.
 * Does not return credentials or account ids.
 */
export async function setPromotionAdsChannelToggle(input: {
  eventId: string;
  slug: string;
  channel: string;
  enabled: boolean;
}): Promise<SetAdsChannelToggleResult> {
  const access = await requireOrganizerEventAccess({
    eventId: input.eventId,
    slug: input.slug,
  });
  if (!access.ok) {
    return { success: false, error: access.error };
  }
  if (!isAdChannelId(input.channel)) {
    return { success: false, error: 'Invalid ad channel.' };
  }
  if (typeof input.enabled !== 'boolean') {
    return { success: false, error: 'Invalid enabled flag.' };
  }

  try {
    const toggles = await setAdsChannelToggle(input.channel, input.enabled);
    revalidatePath(`/organizer/events/${access.event.slug}/promotions`);
    // Never attach secrets — toggles only.
    return {
      success: true,
      toggles: {
        metaAdsEnabled: toggles.metaAdsEnabled,
        linkedInAdsEnabled: toggles.linkedInAdsEnabled,
        googleAdsEnabled: toggles.googleAdsEnabled,
      },
    };
  } catch (err) {
    if (err instanceof AdsChannelToggleEspConflictError) {
      return { success: false, error: err.message };
    }
    return {
      success: false,
      error: 'Could not update ad channel setting.',
    };
  }
}

export async function getPromotionAdsChannelToggles(): Promise<AdsChannelToggles> {
  await requireAdmin();
  return resolveAdsChannelToggles();
}

export type GeneratePromotionsResult =
  | {
      success: true;
      assetSetId: string;
      package: AdAssetPackage;
      skillPack?: SkillAssetPack;
      copySource: 'llm' | 'fallback' | 'provided';
    }
  | { success: false; error: string };

export type DeletePromotionsResult =
  | { success: true }
  | { success: false; error: string };

async function loadEventContext(
  eventId: string
): Promise<SkillEventContext | null> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      name: true,
      description: true,
      startDate: true,
      endDate: true,
      timezone: true,
      hashtag: true,
      websiteUrl: true,
      ticketSaleOpen: true,
      cfpOpen: true,
      themePrimaryColor: true,
      themeAccentColor: true,
      themeDarkBg: true,
      venue: {
        select: { city: true, state: true },
      },
      sessions: {
        where: { speakerName: { not: null } },
        select: { speakerName: true, title: true },
        take: 8,
        orderBy: { startTime: 'asc' },
      },
      ticketTypes: {
        where: { isScholarship: false },
        select: { name: true, price: true },
        take: 5,
        orderBy: { price: 'asc' },
      },
      tracks: {
        select: { name: true, description: true },
        take: 12,
        orderBy: { name: 'asc' },
      },
      sponsors: {
        select: {
          sponsor: { select: { companyName: true } },
          tier: { select: { name: true } },
        },
        take: 12,
        orderBy: { createdAt: 'asc' },
      },
    },
  });
  if (!event) return null;

  const ticketSummary =
    event.ticketTypes.length > 0
      ? event.ticketTypes
          .map((t) => {
            const dollars = (t.price / 100).toFixed(0);
            return `${t.name} ($${dollars})`;
          })
          .join(', ')
      : null;

  return {
    id: event.id,
    slug: event.slug,
    name: event.name,
    description: event.description,
    startDate: event.startDate,
    endDate: event.endDate,
    timezone: event.timezone,
    hashtag: event.hashtag,
    websiteUrl: event.websiteUrl,
    ticketSaleOpen: event.ticketSaleOpen,
    cfpOpen: event.cfpOpen,
    themePrimaryColor: event.themePrimaryColor,
    themeAccentColor: event.themeAccentColor,
    themeDarkBg: event.themeDarkBg,
    venueCity: event.venue?.city ?? null,
    venueState: event.venue?.state ?? null,
    speakers: event.sessions
      .filter((s) => s.speakerName)
      .map((s) => ({ name: s.speakerName!, title: s.title })),
    ticketSummary,
    tracks: event.tracks.map((t) => ({
      name: t.name,
      description: t.description,
    })),
    sponsors: event.sponsors.map((s) => ({
      companyName: s.sponsor.companyName,
      tierName: s.tier?.name ?? null,
    })),
  };
}

export async function generatePromotionAssets(input: {
  eventId: string;
  slug: string;
  intent: string;
  landingTarget: string;
  channelHint: string;
  count?: number;
  brief?: string;
  includeCreative?: boolean;
}): Promise<GeneratePromotionsResult> {
  await requireAdmin();

  if (!isCampaignIntent(input.intent) && input.intent !== 'custom') {
    // allow custom free-form intents only as the custom key
    if (!input.intent || input.intent.length > 64) {
      return { success: false, error: 'Invalid campaign intent.' };
    }
  }
  if (!isLandingTarget(input.landingTarget)) {
    return { success: false, error: 'Invalid landing target.' };
  }
  if (!isChannelHint(input.channelHint)) {
    return { success: false, error: 'Invalid channel hint.' };
  }

  const intent = (
    isCampaignIntent(input.intent) ? input.intent : 'custom'
  ) as CampaignIntent;
  const landingTarget = input.landingTarget as LandingTarget;
  const channelHint = input.channelHint as ChannelHint;
  const count = clampVariantCount(input.count);
  const includeCreative = input.includeCreative !== false;

  let brief: string | null = null;
  if (input.brief?.trim()) {
    try {
      brief = assertSafeFreeText(input.brief, {
        label: 'Brief',
        maxLength: AI_INPUT_MAX_CHARS,
        checkInjection: true,
      });
      brief = clampToMaxLength(brief, AI_INPUT_MAX_CHARS);
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Invalid brief.',
      };
    }
  }

  const event = await prisma.event.findFirst({
    where: { id: input.eventId, slug: input.slug },
    select: { id: true, slug: true },
  });
  if (!event) {
    return { success: false, error: 'Event not found.' };
  }

  const context = await loadEventContext(event.id);
  if (!context) {
    return { success: false, error: 'Event not found.' };
  }

  const { variants: copies, source: copySource } = await generateAdCopy({
    event: context,
    intent,
    channel: channelHint,
    count,
    brief,
  });

  const creatives: Array<AdCreativeAsset | null> = [];
  if (includeCreative) {
    for (let i = 0; i < copies.length; i++) {
      const creative = await generateAdCreative({
        event: context,
        intent,
        copy: copies[i],
        variantIndex: i,
      });
      creatives.push(creative);
    }
  } else {
    for (let i = 0; i < copies.length; i++) creatives.push(null);
  }

  const user = await getCurrentUser().catch(() => null);
  const draftPackage = buildAdAssetPackage({
    event: context,
    intent,
    landingTarget,
    channelHint,
    copies,
    creatives,
  });

  const firstUtm = draftPackage.variants[0]?.utm;
  if (!firstUtm) {
    return { success: false, error: 'No variants generated.' };
  }

  const assetSet = await prisma.adAssetSet.create({
    data: {
      eventId: event.id,
      intent,
      landingTarget,
      channelHint,
      brief,
      utmSource: firstUtm.source,
      utmMedium: firstUtm.medium,
      utmCampaign: firstUtm.campaign,
      copySource,
      status: 'READY',
      createdBy: user?.id ?? null,
      variants: {
        create: draftPackage.variants.map((v) => ({
          variantIndex: v.index,
          headline: v.copy.headline,
          body: v.copy.body,
          cta: v.copy.cta,
          imageUrl: v.creative?.imageUrl ?? null,
          imagePrompt: v.creative?.imagePrompt ?? null,
          imageProvider: v.creative?.provider ?? null,
          imageAlt: v.creative?.alt ?? null,
          landingUrl: v.landingUrl,
          utmSource: v.utm.source,
          utmMedium: v.utm.medium,
          utmCampaign: v.utm.campaign,
          utmContent: v.utm.content ?? null,
        })),
      },
    },
    include: { variants: { orderBy: { variantIndex: 'asc' } } },
  });

  const pkg = buildAdAssetPackage({
    event: context,
    intent,
    landingTarget,
    channelHint,
    copies: assetSet.variants.map(
      (v): AdCopyVariant => ({
        headline: v.headline,
        body: v.body,
        cta: v.cta,
      })
    ),
    creatives: assetSet.variants.map((v) =>
      v.imageUrl || v.imagePrompt
        ? {
            imageUrl: v.imageUrl,
            imagePrompt: v.imagePrompt ?? '',
            alt: v.imageAlt ?? `${context.name} ad creative`,
            provider: (v.imageProvider as AdCreativeAsset['provider']) ?? 'placeholder',
          }
        : null
    ),
    assetSetId: assetSet.id,
    generatedAt: assetSet.createdAt,
  });

  await prisma.adAssetSet.update({
    where: { id: assetSet.id },
    data: { packageJson: pkg as object },
  });

  revalidatePath(`/organizer/events/${input.slug}/promotions`);

  return {
    success: true,
    assetSetId: assetSet.id,
    package: pkg,
    copySource,
  };
}

/**
 * Run a prebuilt promotion playbook (#437). Produces a skill asset pack
 * (copy + creative + targeting + schedule) and persists the nested
 * ad-asset package for channel adapters.
 */
export async function runPromotionPlaybook(input: {
  eventId: string;
  slug: string;
  skillId: string;
  channelHint?: string;
  count?: number;
  brief?: string;
  includeCreative?: boolean;
}): Promise<GeneratePromotionsResult> {
  await requireAdmin();

  if (!getPromotionSkill(input.skillId)) {
    return { success: false, error: 'Unknown promotion playbook.' };
  }

  if (input.channelHint && !isChannelHint(input.channelHint)) {
    return { success: false, error: 'Invalid channel hint.' };
  }

  let briefOverride: string | null | undefined = undefined;
  if (input.brief?.trim()) {
    try {
      briefOverride = assertSafeFreeText(input.brief, {
        label: 'Brief',
        maxLength: AI_INPUT_MAX_CHARS,
        checkInjection: true,
      });
      briefOverride = clampToMaxLength(briefOverride, AI_INPUT_MAX_CHARS);
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Invalid brief.',
      };
    }
  }

  const event = await prisma.event.findFirst({
    where: { id: input.eventId, slug: input.slug },
    select: { id: true, slug: true },
  });
  if (!event) {
    return { success: false, error: 'Event not found.' };
  }

  const context = await loadEventContext(event.id);
  if (!context) {
    return { success: false, error: 'Event not found.' };
  }

  let result;
  try {
    result = await runPromotionSkill({
      skillId: input.skillId,
      event: context,
      overrides: {
        channelHint: input.channelHint as ChannelHint | undefined,
        count: input.count,
        brief: briefOverride,
        includeCreative: input.includeCreative,
      },
    });
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Playbook failed.',
    };
  }

  const { pack, copySource } = result;
  const assets = pack.assets;
  const firstUtm = assets.variants[0]?.utm;
  if (!firstUtm) {
    return { success: false, error: 'No variants generated.' };
  }

  const user = await getCurrentUser().catch(() => null);
  const skill = getPromotionSkill(input.skillId);
  const skillBrief =
    briefOverride !== undefined
      ? briefOverride
      : skill?.buildBrief(context) ?? null;

  const assetSet = await prisma.adAssetSet.create({
    data: {
      eventId: event.id,
      intent: String(assets.intent),
      landingTarget: assets.landingTarget,
      channelHint: assets.channelHint,
      brief: skillBrief
        ? `[skill:${pack.skillId}] ${skillBrief}`
        : `[skill:${pack.skillId}]`,
      utmSource: firstUtm.source,
      utmMedium: firstUtm.medium,
      utmCampaign: firstUtm.campaign,
      copySource,
      status: 'READY',
      createdBy: user?.id ?? null,
      variants: {
        create: assets.variants.map((v) => ({
          variantIndex: v.index,
          headline: v.copy.headline,
          body: v.copy.body,
          cta: v.copy.cta,
          imageUrl: v.creative?.imageUrl ?? null,
          imagePrompt: v.creative?.imagePrompt ?? null,
          imageProvider: v.creative?.provider ?? null,
          imageAlt: v.creative?.alt ?? null,
          landingUrl: v.landingUrl,
          utmSource: v.utm.source,
          utmMedium: v.utm.medium,
          utmCampaign: v.utm.campaign,
          utmContent: v.utm.content ?? null,
        })),
      },
    },
    include: { variants: { orderBy: { variantIndex: 'asc' } } },
  });

  const finalAssets = buildAdAssetPackage({
    event: context,
    intent: assets.intent,
    landingTarget: assets.landingTarget,
    channelHint: assets.channelHint,
    copies: assetSet.variants.map(
      (v): AdCopyVariant => ({
        headline: v.headline,
        body: v.body,
        cta: v.cta,
      })
    ),
    creatives: assetSet.variants.map((v) =>
      v.imageUrl || v.imagePrompt
        ? {
            imageUrl: v.imageUrl,
            imagePrompt: v.imagePrompt ?? '',
            alt: v.imageAlt ?? `${context.name} ad creative`,
            provider:
              (v.imageProvider as AdCreativeAsset['provider']) ?? 'placeholder',
          }
        : null
    ),
    assetSetId: assetSet.id,
    generatedAt: assetSet.createdAt,
  });

  const finalPack: SkillAssetPack = {
    ...pack,
    assets: finalAssets,
    generatedAt: assetSet.createdAt.toISOString(),
  };

  await prisma.adAssetSet.update({
    where: { id: assetSet.id },
    data: { packageJson: finalPack as object },
  });

  revalidatePath(`/organizer/events/${input.slug}/promotions`);

  return {
    success: true,
    assetSetId: assetSet.id,
    package: finalAssets,
    skillPack: finalPack,
    copySource,
  };
}

export async function listPromotionPlaybooks(): Promise<
  ReturnType<typeof listPromotionSkillSummaries>
> {
  await requireAdmin();
  return listPromotionSkillSummaries();
}

export async function deletePromotionAssetSet(input: {
  eventId: string;
  slug: string;
  assetSetId: string;
}): Promise<DeletePromotionsResult> {
  await requireAdmin();

  const existing = await prisma.adAssetSet.findFirst({
    where: {
      id: input.assetSetId,
      eventId: input.eventId,
      event: { slug: input.slug },
    },
    select: { id: true },
  });
  if (!existing) {
    return { success: false, error: 'Asset set not found.' };
  }

  await prisma.adAssetSet.delete({ where: { id: existing.id } });
  revalidatePath(`/organizer/events/${input.slug}/promotions`);
  return { success: true };
}

export async function exportPromotionAssetSet(input: {
  eventId: string;
  slug: string;
  assetSetId: string;
}): Promise<
  | { success: true; json: string; filename: string }
  | { success: false; error: string }
> {
  await requireAdmin();

  const set = await prisma.adAssetSet.findFirst({
    where: {
      id: input.assetSetId,
      eventId: input.eventId,
      event: { slug: input.slug },
    },
    include: {
      event: { select: { id: true, slug: true, name: true } },
      variants: { orderBy: { variantIndex: 'asc' } },
    },
  });
  if (!set) {
    return { success: false, error: 'Asset set not found.' };
  }

  const stored = set.packageJson;
  if (
    stored &&
    typeof stored === 'object' &&
    (stored as { kind?: string }).kind === 'skill-asset-pack'
  ) {
    const skillPack = stored as unknown as SkillAssetPack;
    return {
      success: true,
      json: `${JSON.stringify(skillPack, null, 2)}\n`,
      filename: `skill-pack-${set.event.slug}-${skillPack.skillId}-${set.id.slice(0, 8)}.json`,
    };
  }

  let pkg: AdAssetPackage | null = adPackageFromStoredJson(stored);
  if (!pkg) {
    pkg = buildAdAssetPackage({
      event: {
        id: set.event.id,
        slug: set.event.slug,
        name: set.event.name,
        startDate: new Date(),
        endDate: new Date(),
      },
      intent: set.intent,
      landingTarget: set.landingTarget as LandingTarget,
      channelHint: set.channelHint as ChannelHint,
      copies: set.variants.map((v) => ({
        headline: v.headline,
        body: v.body,
        cta: v.cta,
      })),
      creatives: set.variants.map((v) =>
        v.imageUrl || v.imagePrompt
          ? {
              imageUrl: v.imageUrl,
              imagePrompt: v.imagePrompt ?? '',
              alt: v.imageAlt ?? 'Ad creative',
              provider:
                (v.imageProvider as AdCreativeAsset['provider']) ??
                'placeholder',
            }
          : null
      ),
      assetSetId: set.id,
      generatedAt: set.createdAt,
    });
  }

  return {
    success: true,
    json: serializeAdAssetPackage(pkg),
    filename: `ad-assets-${set.event.slug}-${set.intent}-${set.id.slice(0, 8)}.json`,
  };
}

// ─── #440 LinkedIn Ads channel ───────────────────────────────────────────

export type LinkedInConnectionActionResult =
  | { success: true; state: AdChannelConnectionState }
  | { success: false; error: string };

export async function getLinkedInAdsConnectionState(): Promise<LinkedInConnectionActionResult> {
  await requireAdmin();
  try {
    const state = await getLinkedInConnectionState();
    return { success: true, state };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Could not load LinkedIn state.',
    };
  }
}

export type PushLinkedInCampaignResult =
  | {
      success: true;
      campaignId: string;
      externalCampaignId: string;
      landingUrls: string[];
    }
  | { success: false; error: string; credentialError?: boolean };

/**
 * Create a LinkedIn Campaign Manager campaign (+ text creatives) from a
 * stored AdAssetSet. Landing URLs are taken from the package and must keep UTMs.
 */
export async function pushAssetSetToLinkedIn(input: {
  eventId: string;
  slug: string;
  assetSetId: string;
  dailyBudgetAmount?: string;
  status?: 'DRAFT' | 'ACTIVE' | 'PAUSED';
}): Promise<PushLinkedInCampaignResult> {
  const access = await requireOrganizerEventAccess({
    eventId: input.eventId,
    slug: input.slug,
  });
  if (!access.ok) {
    return { success: false, error: access.error };
  }
  if (!(await isAdsChannelEnabledForSite('linkedin'))) {
    return { success: false, error: channelDisabledMessage('linkedin') };
  }
  const userId = access.userId;

  const set = await prisma.adAssetSet.findFirst({
    where: {
      id: input.assetSetId,
      eventId: access.event.id,
      event: { slug: access.event.slug },
    },
    include: {
      event: { select: { id: true, slug: true, name: true } },
      variants: { orderBy: { variantIndex: 'asc' } },
    },
  });
  if (!set) {
    return { success: false, error: 'Asset set not found.' };
  }

  // Skill packs (#437) nest the ad package under `assets`; unwrap so
  // LinkedIn (#440) always receives a plain AdAssetPackage.
  let pkg: AdAssetPackage | null = adPackageFromStoredJson(set.packageJson);
  if (!pkg) {
    pkg = buildAdAssetPackage({
      event: {
        id: set.event.id,
        slug: set.event.slug,
        name: set.event.name,
        startDate: new Date(),
        endDate: new Date(),
      },
      intent: set.intent,
      landingTarget: set.landingTarget as LandingTarget,
      channelHint: 'linkedin',
      copies: set.variants.map((v) => ({
        headline: v.headline,
        body: v.body,
        cta: v.cta,
      })),
      creatives: set.variants.map((v) =>
        v.imageUrl || v.imagePrompt
          ? {
              imageUrl: v.imageUrl,
              imagePrompt: v.imagePrompt ?? '',
              alt: v.imageAlt ?? 'Ad creative',
              provider:
                (v.imageProvider as AdCreativeAsset['provider']) ??
                'placeholder',
            }
          : null
      ),
      assetSetId: set.id,
      generatedAt: set.createdAt,
    });
  }

  // Force channel UTM consistency for LinkedIn when the set was generated
  // with another channelHint — still use each variant's stored landingUrl
  // (already UTM-tagged) rather than rebuilding, so existing UTMs stay.
  for (const v of pkg.variants) {
    if (!hasRequiredUtm(v.landingUrl)) {
      return {
        success: false,
        error: `Variant landing URL is missing UTMs: ${v.landingUrl}`,
      };
    }
  }

  const adapter = createLinkedInAdapter();
  const result = await adapter.createCampaignFromPackage({
    event: set.event,
    package: pkg,
    assetSetId: set.id,
    dailyBudgetAmount: input.dailyBudgetAmount,
    status: input.status ?? 'DRAFT',
  });

  if (!result.success || !result.externalCampaignId) {
    return {
      success: false,
      error: result.error ?? 'LinkedIn campaign create failed.',
      credentialError: result.credentialError,
    };
  }

  const primaryLanding =
    result.landingUrls?.[0] ?? pkg.variants[0]?.landingUrl ?? '';

  const row = await prisma.linkedInAdCampaign.create({
    data: {
      eventId: set.event.id,
      assetSetId: set.id,
      linkedInCampaignId: result.externalCampaignId,
      linkedInCampaignGroupId: result.externalCampaignGroupId ?? null,
      name: `${set.event.name} — ${set.intent}`,
      status: input.status ?? 'DRAFT',
      landingUrl: primaryLanding,
      dailyBudgetAmount: input.dailyBudgetAmount ?? '25.00',
      currencyCode: 'USD',
      creativeIdsJson: (result.creatives ?? []) as object[],
      packageSnapshot: pkg as object,
      createdByClerkId: userId,
    },
  });

  revalidatePath(`/organizer/events/${input.slug}/promotions`);

  return {
    success: true,
    campaignId: row.id,
    externalCampaignId: result.externalCampaignId,
    landingUrls: result.landingUrls ?? [],
  };
}

export type UpdateLinkedInCampaignResult =
  | { success: true; status: string }
  | { success: false; error: string; credentialError?: boolean };

export async function updateLinkedInCampaignStatus(input: {
  eventId: string;
  slug: string;
  campaignId: string;
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | 'DRAFT';
}): Promise<UpdateLinkedInCampaignResult> {
  await requireAdmin();

  // Gate before any local row mutation — OFF must not corrupt campaign status.
  if (!(await isAdsChannelEnabledForSite('linkedin'))) {
    return { success: false, error: channelDisabledMessage('linkedin') };
  }

  const row = await prisma.linkedInAdCampaign.findFirst({
    where: {
      id: input.campaignId,
      eventId: input.eventId,
      event: { slug: input.slug },
    },
  });
  if (!row) {
    return { success: false, error: 'Campaign not found.' };
  }

  const adapter = createLinkedInAdapter();
  const result = await adapter.updateCampaignStatus({
    externalCampaignId: row.linkedInCampaignId,
    status: input.status,
  });

  if (!result.success) {
    await prisma.linkedInAdCampaign.update({
      where: { id: row.id },
      data: { lastError: result.error ?? 'Update failed', status: 'ERROR' },
    });
    return {
      success: false,
      error: result.error ?? 'Update failed',
      credentialError: result.credentialError,
    };
  }

  await prisma.linkedInAdCampaign.update({
    where: { id: row.id },
    data: {
      status: input.status,
      lastError: null,
    },
  });

  revalidatePath(`/organizer/events/${input.slug}/promotions`);
  return { success: true, status: input.status };
}

export async function testLinkedInAdsConnection(): Promise<
  | { success: true; detail?: string }
  | { success: false; error: string }
> {
  await requireAdmin();
  if (!(await isAdsChannelEnabledForSite('linkedin'))) {
    return { success: false, error: channelDisabledMessage('linkedin') };
  }
  const adapter = createLinkedInAdapter();
  const result = await adapter.testConnection();
  if (!result.ok) {
    return {
      success: false,
      error: maskSensitiveIdsInText(
        result.error ?? 'Connection test failed.',
      ),
    };
  }
  return {
    success: true,
    detail: result.detail
      ? maskSensitiveIdsInText(result.detail)
      : undefined,
  };
}

// ─── #438 Meta Ads channel ───────────────────────────────────────────────

export type MetaConnectionActionResult =
  | { success: true; state: AdChannelConnectionState }
  | { success: false; error: string };

export async function getMetaAdsConnectionState(): Promise<MetaConnectionActionResult> {
  await requireAdmin();
  try {
    const state = await getMetaConnectionState();
    return { success: true, state };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Could not load Meta state.',
    };
  }
}

export type PushMetaCampaignResult =
  | {
      success: true;
      campaignId: string;
      externalCampaignId: string;
      landingUrls: string[];
    }
  | { success: false; error: string; credentialError?: boolean };

/**
 * Create a Meta Marketing API campaign (+ ad set + link creatives/ads) from a
 * stored AdAssetSet. Landing URLs are taken from the package and must keep UTMs.
 */
export async function pushAssetSetToMeta(input: {
  eventId: string;
  slug: string;
  assetSetId: string;
  dailyBudgetAmount?: string;
  status?: 'DRAFT' | 'ACTIVE' | 'PAUSED';
}): Promise<PushMetaCampaignResult> {
  const access = await requireOrganizerEventAccess({
    eventId: input.eventId,
    slug: input.slug,
  });
  if (!access.ok) {
    return { success: false, error: access.error };
  }
  if (!(await isAdsChannelEnabledForSite('meta'))) {
    return { success: false, error: channelDisabledMessage('meta') };
  }
  const userId = access.userId;

  const set = await prisma.adAssetSet.findFirst({
    where: {
      id: input.assetSetId,
      eventId: access.event.id,
      event: { slug: access.event.slug },
    },
    include: {
      event: { select: { id: true, slug: true, name: true } },
      variants: { orderBy: { variantIndex: 'asc' } },
    },
  });
  if (!set) {
    return { success: false, error: 'Asset set not found.' };
  }

  let pkg: AdAssetPackage;
  if (set.packageJson && typeof set.packageJson === 'object') {
    pkg = set.packageJson as unknown as AdAssetPackage;
  } else {
    pkg = buildAdAssetPackage({
      event: {
        id: set.event.id,
        slug: set.event.slug,
        name: set.event.name,
        startDate: new Date(),
        endDate: new Date(),
      },
      intent: set.intent,
      landingTarget: set.landingTarget as LandingTarget,
      channelHint: 'meta',
      copies: set.variants.map((v) => ({
        headline: v.headline,
        body: v.body,
        cta: v.cta,
      })),
      creatives: set.variants.map((v) =>
        v.imageUrl || v.imagePrompt
          ? {
              imageUrl: v.imageUrl,
              imagePrompt: v.imagePrompt ?? '',
              alt: v.imageAlt ?? 'Ad creative',
              provider:
                (v.imageProvider as AdCreativeAsset['provider']) ??
                'placeholder',
            }
          : null
      ),
      assetSetId: set.id,
      generatedAt: set.createdAt,
    });
  }

  for (const v of pkg.variants) {
    if (!hasRequiredUtm(v.landingUrl)) {
      return {
        success: false,
        error: `Variant landing URL is missing UTMs: ${v.landingUrl}`,
      };
    }
  }

  const adapter = createMetaAdapter();
  const result = await adapter.createCampaignFromPackage({
    event: set.event,
    package: pkg,
    assetSetId: set.id,
    dailyBudgetAmount: input.dailyBudgetAmount,
    status: input.status ?? 'DRAFT',
  });

  if (!result.success || !result.externalCampaignId) {
    return {
      success: false,
      error: result.error ?? 'Meta campaign create failed.',
      credentialError: result.credentialError,
    };
  }

  const primaryLanding =
    result.landingUrls?.[0] ?? pkg.variants[0]?.landingUrl ?? '';

  const row = await prisma.metaAdCampaign.create({
    data: {
      eventId: set.event.id,
      assetSetId: set.id,
      metaCampaignId: result.externalCampaignId,
      metaAdSetId: result.externalCampaignGroupId ?? null,
      name: `${set.event.name} — ${set.intent}`,
      status: input.status ?? 'DRAFT',
      landingUrl: primaryLanding,
      dailyBudgetAmount: input.dailyBudgetAmount ?? '25.00',
      currencyCode: 'USD',
      creativeIdsJson: (result.creatives ?? []) as object[],
      packageSnapshot: pkg as object,
      createdByClerkId: userId,
    },
  });

  revalidatePath(`/organizer/events/${input.slug}/promotions`);

  return {
    success: true,
    campaignId: row.id,
    externalCampaignId: result.externalCampaignId,
    landingUrls: result.landingUrls ?? [],
  };
}

export type UpdateMetaCampaignResult =
  | { success: true; status: string }
  | { success: false; error: string; credentialError?: boolean };

export async function updateMetaCampaignStatus(input: {
  eventId: string;
  slug: string;
  campaignId: string;
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | 'DRAFT';
}): Promise<UpdateMetaCampaignResult> {
  await requireAdmin();

  // Gate before any local row mutation — OFF must not corrupt campaign status.
  if (!(await isAdsChannelEnabledForSite('meta'))) {
    return { success: false, error: channelDisabledMessage('meta') };
  }

  const row = await prisma.metaAdCampaign.findFirst({
    where: {
      id: input.campaignId,
      eventId: input.eventId,
      event: { slug: input.slug },
    },
  });
  if (!row) {
    return { success: false, error: 'Campaign not found.' };
  }

  const adapter = createMetaAdapter();
  const result = await adapter.updateCampaignStatus({
    externalCampaignId: row.metaCampaignId,
    status: input.status,
  });

  if (!result.success) {
    await prisma.metaAdCampaign.update({
      where: { id: row.id },
      data: { lastError: result.error ?? 'Update failed', status: 'ERROR' },
    });
    return {
      success: false,
      error: result.error ?? 'Update failed',
      credentialError: result.credentialError,
    };
  }

  await prisma.metaAdCampaign.update({
    where: { id: row.id },
    data: {
      status: input.status,
      lastError: null,
    },
  });

  revalidatePath(`/organizer/events/${input.slug}/promotions`);
  return { success: true, status: input.status };
}

export async function testMetaAdsConnection(): Promise<
  | { success: true; detail?: string }
  | { success: false; error: string }
> {
  await requireAdmin();
  if (!(await isAdsChannelEnabledForSite('meta'))) {
    return { success: false, error: channelDisabledMessage('meta') };
  }
  const adapter = createMetaAdapter();
  const result = await adapter.testConnection();
  if (!result.ok) {
    return {
      success: false,
      error: maskSensitiveIdsInText(
        result.error ?? 'Connection test failed.',
      ),
    };
  }
  // Never ship full ad-account ids / token-shaped strings to the client.
  return {
    success: true,
    detail: result.detail
      ? maskSensitiveIdsInText(result.detail)
      : undefined,
  };
}

// ─── #439 Google Ads channel ─────────────────────────────────────────────

export type GoogleAdsConnectionActionResult =
  | { success: true; state: AdChannelConnectionState }
  | { success: false; error: string };

export async function getGoogleAdsConnectionActionState(): Promise<GoogleAdsConnectionActionResult> {
  await requireAdmin();
  try {
    const state = await getGoogleAdsConnectionState();
    return { success: true, state };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : 'Could not load Google Ads state.',
    };
  }
}

export type PushGoogleAdsCampaignResult =
  | {
      success: true;
      campaignId: string;
      externalCampaignId: string;
      externalAdGroupId?: string;
      landingUrls: string[];
    }
  | { success: false; error: string; credentialError?: boolean };

/**
 * Create a Google Ads Search campaign + ad group + RSA ads from a stored
 * AdAssetSet. Landing URLs are taken from the package and must keep UTMs.
 */
export async function pushAssetSetToGoogleAds(input: {
  eventId: string;
  slug: string;
  assetSetId: string;
  dailyBudgetAmount?: string;
  status?: 'DRAFT' | 'ACTIVE' | 'PAUSED';
}): Promise<PushGoogleAdsCampaignResult> {
  const access = await requireOrganizerEventAccess({
    eventId: input.eventId,
    slug: input.slug,
  });
  if (!access.ok) {
    return { success: false, error: access.error };
  }
  if (!(await isAdsChannelEnabledForSite('google'))) {
    return { success: false, error: channelDisabledMessage('google') };
  }
  const userId = access.userId;

  const set = await prisma.adAssetSet.findFirst({
    where: {
      id: input.assetSetId,
      eventId: access.event.id,
      event: { slug: access.event.slug },
    },
    include: {
      event: { select: { id: true, slug: true, name: true } },
      variants: { orderBy: { variantIndex: 'asc' } },
    },
  });
  if (!set) {
    return { success: false, error: 'Asset set not found.' };
  }

  let pkg: AdAssetPackage;
  if (set.packageJson && typeof set.packageJson === 'object') {
    pkg = set.packageJson as unknown as AdAssetPackage;
  } else {
    pkg = buildAdAssetPackage({
      event: {
        id: set.event.id,
        slug: set.event.slug,
        name: set.event.name,
        startDate: new Date(),
        endDate: new Date(),
      },
      intent: set.intent,
      landingTarget: set.landingTarget as LandingTarget,
      channelHint: 'google',
      copies: set.variants.map((v) => ({
        headline: v.headline,
        body: v.body,
        cta: v.cta,
      })),
      creatives: set.variants.map((v) =>
        v.imageUrl || v.imagePrompt
          ? {
              imageUrl: v.imageUrl,
              imagePrompt: v.imagePrompt ?? '',
              alt: v.imageAlt ?? 'Ad creative',
              provider:
                (v.imageProvider as AdCreativeAsset['provider']) ??
                'placeholder',
            }
          : null
      ),
      assetSetId: set.id,
      generatedAt: set.createdAt,
    });
  }

  for (const v of pkg.variants) {
    if (!hasRequiredUtm(v.landingUrl)) {
      return {
        success: false,
        error: `Variant landing URL is missing UTMs: ${v.landingUrl}`,
      };
    }
  }

  const adapter = createGoogleAdsAdapter();
  const result = await adapter.createCampaignFromPackage({
    event: set.event,
    package: pkg,
    assetSetId: set.id,
    dailyBudgetAmount: input.dailyBudgetAmount,
    status: input.status ?? 'DRAFT',
  });

  if (!result.success || !result.externalCampaignId) {
    return {
      success: false,
      error: result.error ?? 'Google Ads campaign create failed.',
      credentialError: result.credentialError,
    };
  }

  const primaryLanding =
    result.landingUrls?.[0] ?? pkg.variants[0]?.landingUrl ?? '';
  const localStatus = input.status ?? 'DRAFT';

  const row = await prisma.googleAdsCampaign.create({
    data: {
      eventId: set.event.id,
      assetSetId: set.id,
      googleCampaignId: result.externalCampaignId,
      googleBudgetId: null,
      name: `${set.event.name} — ${set.intent}`,
      status: localStatus,
      landingUrl: primaryLanding,
      dailyBudgetAmount: input.dailyBudgetAmount ?? '25.00',
      currencyCode: 'USD',
      packageSnapshot: pkg as object,
      createdByClerkId: userId,
      adGroups: result.externalCampaignGroupId
        ? {
            create: {
              googleAdGroupId: result.externalCampaignGroupId,
              name: `${set.event.name} — ad group`,
              status: localStatus === 'ACTIVE' ? 'ENABLED' : 'PAUSED',
              ads: {
                create: (result.creatives ?? []).map((c) => ({
                  googleAdId: c.externalCreativeId ?? `pending-${c.variantIndex}`,
                  headline: c.headline,
                  landingUrl: c.landingUrl,
                  status: localStatus === 'ACTIVE' ? 'ENABLED' : 'PAUSED',
                  variantIndex: c.variantIndex,
                })),
              },
            },
          }
        : undefined,
    },
  });

  revalidatePath(`/organizer/events/${input.slug}/promotions`);

  return {
    success: true,
    campaignId: row.id,
    externalCampaignId: result.externalCampaignId,
    externalAdGroupId: result.externalCampaignGroupId,
    landingUrls: result.landingUrls ?? [],
  };
}

export type UpdateGoogleAdsCampaignResult =
  | { success: true; status: string }
  | { success: false; error: string; credentialError?: boolean };

export async function updateGoogleAdsCampaignStatus(input: {
  eventId: string;
  slug: string;
  campaignId: string;
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | 'DRAFT';
}): Promise<UpdateGoogleAdsCampaignResult> {
  await requireAdmin();

  // Gate before any local row mutation — OFF must not corrupt campaign status.
  if (!(await isAdsChannelEnabledForSite('google'))) {
    return { success: false, error: channelDisabledMessage('google') };
  }

  const row = await prisma.googleAdsCampaign.findFirst({
    where: {
      id: input.campaignId,
      eventId: input.eventId,
      event: { slug: input.slug },
    },
  });
  if (!row) {
    return { success: false, error: 'Campaign not found.' };
  }

  const adapter = createGoogleAdsAdapter();
  const result = await adapter.updateCampaignStatus({
    externalCampaignId: row.googleCampaignId,
    status: input.status,
  });

  if (!result.success) {
    await prisma.googleAdsCampaign.update({
      where: { id: row.id },
      data: { lastError: result.error ?? 'Update failed', status: 'ERROR' },
    });
    return {
      success: false,
      error: result.error ?? 'Update failed',
      credentialError: result.credentialError,
    };
  }

  await prisma.googleAdsCampaign.update({
    where: { id: row.id },
    data: {
      status: input.status,
      lastError: null,
    },
  });

  revalidatePath(`/organizer/events/${input.slug}/promotions`);
  return { success: true, status: input.status };
}

export async function testGoogleAdsConnection(): Promise<
  | { success: true; detail?: string }
  | { success: false; error: string }
> {
  await requireAdmin();
  if (!(await isAdsChannelEnabledForSite('google'))) {
    return { success: false, error: channelDisabledMessage('google') };
  }
  const adapter = createGoogleAdsAdapter();
  const result = await adapter.testConnection();
  if (!result.ok) {
    return {
      success: false,
      error: maskSensitiveIdsInText(
        result.error ?? 'Connection test failed.',
      ),
    };
  }
  return {
    success: true,
    detail: result.detail
      ? maskSensitiveIdsInText(result.detail)
      : undefined,
  };
}

export type SyncPromoSpendResult =
  | {
      success: true;
      written: number;
      degraded: Array<{ provider: string; reason?: string }>;
      byChannel: ChannelRoiRow[];
      notes: string[];
    }
  | { success: false; error: string };

/**
 * Attempt live spend pulls from configured channel providers and upsert any
 * snapshots into PromoChannelPerformance. Always safe when providers degrade —
 * attribution still shows UTM registrations without spend.
 */
export async function syncPromoChannelSpend(input: {
  eventId: string;
  slug: string;
}): Promise<SyncPromoSpendResult> {
  await requireAdmin();

  const event = await prisma.event.findFirst({
    where: { id: input.eventId, slug: input.slug },
    select: { id: true, timezone: true },
  });
  if (!event) {
    return { success: false, error: 'Event not found.' };
  }

  const through = new Date();
  const from = new Date(through.getTime() - 30 * 24 * 60 * 60 * 1000);

  const live = await fetchAllChannelPerformance({
    eventId: event.id,
    eventSlug: input.slug,
    range: { from, through },
  });

  // Persist per-day only when providers return real snapshots. Degraded empty
  // results intentionally write nothing so UI keeps "missing spend" honesty.
  let written = 0;
  if (live.snapshots.length > 0) {
    // Bucket by UTC day so multi-day pulls land on the correct metricDate.
    const byDay = new Map<string, typeof live.snapshots>();
    for (const snap of live.snapshots) {
      // Providers that do not yet stamp dates are stored on "today".
      const dayKey = through.toISOString().slice(0, 10);
      const list = byDay.get(dayKey) ?? [];
      list.push(snap);
      byDay.set(dayKey, list);
    }
    for (const [day, snaps] of byDay) {
      const [y, m, d] = day.split('-').map(Number);
      const metricDate = new Date(Date.UTC(y, m - 1, d));
      // Prefer the first non-stub provider label on the batch.
      const provider =
        live.results.find((r) => !r.degraded || r.snapshots.length > 0)
          ?.provider ?? 'manual';
      written += await upsertSpendSnapshots(prisma, {
        eventId: event.id,
        metricDate,
        provider,
        snapshots: snaps,
      });
    }
  }

  const roi = await computePaidPromoRoi({
    eventId: event.id,
    timezone: event.timezone || 'America/New_York',
    touch: 'last',
  });

  revalidatePath(`/organizer/events/${input.slug}/promotions`);

  return {
    success: true,
    written,
    degraded: live.degradedProviders,
    byChannel: roi.byChannel,
    notes: [
      ...roi.notes,
      ...live.degradedProviders
        .map((d) => d.reason)
        .filter((r): r is string => Boolean(r)),
    ],
  };
}
