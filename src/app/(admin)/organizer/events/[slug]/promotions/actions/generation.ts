'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { requireEventPermission, requireSiteAdmin } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { adPackageFromStoredJson, buildAdAssetPackage, clampVariantCount, generateAdCopy, generateAdCreative, getPromotionSkill, isCampaignIntent, isChannelHint, isLandingTarget, listPromotionSkillSummaries, runPromotionSkill, serializeAdAssetPackage, type AdAssetPackage, type AdCopyVariant, type AdCreativeAsset, type CampaignIntent, type ChannelHint, type LandingTarget, type SkillAssetPack } from "@/lib/promotions";
import { AI_INPUT_MAX_CHARS, assertSafeFreeText, clampToMaxLength } from "@/lib/input-security";
import { loadEventContext } from "./_shared";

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
  await requireEventPermission("event:manage", { eventId: input.eventId });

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
  await requireEventPermission("event:manage", { eventId: input.eventId });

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
  await requireSiteAdmin();
  return listPromotionSkillSummaries();
}

export async function deletePromotionAssetSet(input: {
  eventId: string;
  slug: string;
  assetSetId: string;
}): Promise<DeletePromotionsResult> {
  await requireEventPermission("event:manage", { eventId: input.eventId });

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
  await requireEventPermission("event:manage", { eventId: input.eventId });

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
