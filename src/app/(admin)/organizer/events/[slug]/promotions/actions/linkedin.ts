'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { revalidatePath } from "next/cache";
import { requireEventPermission, requireSiteAdmin } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { adPackageFromStoredJson, buildAdAssetPackage, type AdAssetPackage, type AdCreativeAsset, type LandingTarget } from "@/lib/promotions";
import { hasRequiredUtm } from "@/lib/promotions/utm";
import { createLinkedInAdapter } from "@/lib/promotions/channels/linkedin/adapter";
import { getLinkedInConnectionState } from "@/lib/promotions/channels/linkedin/connection";
import type { AdChannelConnectionState } from "@/lib/promotions/channels/types";
import { channelDisabledMessage, maskSensitiveIdsInText } from "@/lib/promotions/ads-channel-toggles";
import { isAdsChannelEnabledForSite } from "@/lib/site-integration-settings";
import { requireOrganizerEventAccess } from "./_shared";

export type LinkedInConnectionActionResult =
  | { success: true; state: AdChannelConnectionState }
  | { success: false; error: string };

export async function getLinkedInAdsConnectionState(): Promise<LinkedInConnectionActionResult> {
  await requireSiteAdmin();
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
  | {
      success: false;
      error: string;
      credentialError?: boolean;
      budgetMismatch?: boolean;
    };

/**
 * Create a LinkedIn Campaign Manager campaign (+ text creatives) from a
 * stored AdAssetSet. Landing URLs are taken from the package and must keep UTMs.
 */

export async function pushAssetSetToLinkedIn(input: {
  eventId: string;
  slug: string;
  assetSetId: string;
  dailyBudgetAmount?: string;
  /** Amount the operator saw and confirmed. Compared only — never submitted. */
  confirmedBudget: string;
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
    dailyBudgetAmount: submittedBudget,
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
      dailyBudgetAmount: submittedBudget,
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
  | { success: false; error: string; credentialError?: boolean; budgetMismatch?: boolean };

export async function updateLinkedInCampaignStatus(input: {
  eventId: string;
  slug: string;
  campaignId: string;
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | 'DRAFT';
  /** Amount the operator saw and confirmed. Required, and compared, only when activating spend. */
  confirmedBudget?: string;
}): Promise<UpdateLinkedInCampaignResult> {
  await requireEventPermission("event:manage", { eventId: input.eventId });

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
  await requireSiteAdmin();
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
