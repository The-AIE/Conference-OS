'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { revalidatePath } from "next/cache";
import { requireEventPermission, requireSiteAdmin } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { buildAdAssetPackage, type AdAssetPackage, type AdCreativeAsset, type LandingTarget } from "@/lib/promotions";
import { hasRequiredUtm } from "@/lib/promotions/utm";
import { createGoogleAdsAdapter } from "@/lib/promotions/channels/google/adapter";
import { getGoogleAdsConnectionState } from "@/lib/promotions/channels/google/connection";
import type { AdChannelConnectionState } from "@/lib/promotions/channels/types";
import { channelDisabledMessage, maskSensitiveIdsInText } from "@/lib/promotions/ads-channel-toggles";
import { isAdsChannelEnabledForSite } from "@/lib/site-integration-settings";
import { requireOrganizerEventAccess } from "./_shared";

export type GoogleAdsConnectionActionResult =
  | { success: true; state: AdChannelConnectionState }
  | { success: false; error: string };

export async function getGoogleAdsConnectionActionState(): Promise<GoogleAdsConnectionActionResult> {
  await requireSiteAdmin();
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
  | {
      success: false;
      error: string;
      credentialError?: boolean;
      budgetMismatch?: boolean;
    };

/**
 * Create a Google Ads Search campaign + ad group + RSA ads from a stored
 * AdAssetSet. Landing URLs are taken from the package and must keep UTMs.
 */

export async function pushAssetSetToGoogleAds(input: {
  eventId: string;
  slug: string;
  assetSetId: string;
  dailyBudgetAmount?: string;
  /** Amount the operator saw and confirmed. Compared only — never submitted. */
  confirmedBudget: string;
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
  const submittedBudget = input.dailyBudgetAmount ?? '25.00';
  if (input.confirmedBudget !== submittedBudget) {
    return {
      success: false,
      error:
        'Spend confirmation does not match the daily budget about to be submitted.',
      budgetMismatch: true,
    };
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
    dailyBudgetAmount: submittedBudget,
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
      dailyBudgetAmount: submittedBudget,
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
  | { success: false; error: string; credentialError?: boolean; budgetMismatch?: boolean };

export async function updateGoogleAdsCampaignStatus(input: {
  eventId: string;
  slug: string;
  campaignId: string;
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | 'DRAFT';
  /** Amount the operator saw and confirmed. Required, and compared, only when activating spend. */
  confirmedBudget?: string;
}): Promise<UpdateGoogleAdsCampaignResult> {
  await requireEventPermission("event:manage", { eventId: input.eventId });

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

  if (input.status === 'ACTIVE') {
    const liveBudget = row.dailyBudgetAmount ?? '25.00';
    if (input.confirmedBudget !== liveBudget) {
      return {
        success: false,
        error:
          'Spend confirmation does not match the campaign daily budget.',
        budgetMismatch: true,
      };
    }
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
  await requireSiteAdmin();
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
