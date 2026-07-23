/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  buildAdLandingUrl,
  buildAdUtmParams,
  hasRequiredUtm,
} from './utm';
import type {
  AdAssetPackage,
  AdAssetVariant,
  AdCopyVariant,
  AdCreativeAsset,
  CampaignIntent,
  ChannelHint,
  EventAdContext,
  LandingTarget,
} from './types';

/**
 * Assemble a versioned export package from copy + optional creative + UTMs.
 * This is the handoff document for Meta/Google/LinkedIn adapters and the
 * skills library (#437).
 */
export function buildAdAssetPackage(input: {
  event: EventAdContext;
  intent: CampaignIntent | string;
  landingTarget: LandingTarget;
  channelHint: ChannelHint;
  copies: AdCopyVariant[];
  creatives?: Array<AdCreativeAsset | null>;
  assetSetId?: string;
  generatedAt?: Date | string;
  origin?: string;
}): AdAssetPackage {
  const variants: AdAssetVariant[] = input.copies.map((copy, index) => {
    const utm = buildAdUtmParams({
      channel: input.channelHint,
      eventSlug: input.event.slug,
      intent: input.intent,
      content: `v${index + 1}`,
    });
    const landingUrl = buildAdLandingUrl({
      eventSlug: input.event.slug,
      landingTarget: input.landingTarget,
      utm,
      origin: input.origin,
    });

    if (!hasRequiredUtm(landingUrl)) {
      throw new Error(
        `Landing URL missing required UTM params for variant ${index}`
      );
    }

    return {
      index,
      copy,
      creative: input.creatives?.[index] ?? null,
      landingUrl,
      utm,
    };
  });

  const generatedAt =
    input.generatedAt instanceof Date
      ? input.generatedAt.toISOString()
      : input.generatedAt ?? new Date().toISOString();

  return {
    version: 1,
    kind: 'ad-asset-package',
    event: {
      id: input.event.id,
      slug: input.event.slug,
      name: input.event.name,
    },
    intent: input.intent,
    landingTarget: input.landingTarget,
    channelHint: input.channelHint,
    variants,
    generatedAt,
    ...(input.assetSetId ? { assetSetId: input.assetSetId } : {}),
  };
}

/** Pretty-print JSON for organizer download / channel adapter handoff. */
export function serializeAdAssetPackage(pkg: AdAssetPackage): string {
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

export function parseAdAssetPackage(raw: unknown): AdAssetPackage | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.kind !== 'ad-asset-package' || obj.version !== 1) return null;
  if (!obj.event || typeof obj.event !== 'object') return null;
  if (!Array.isArray(obj.variants)) return null;
  return raw as AdAssetPackage;
}

/**
 * Persist skill packs inside AdAssetSet.packageJson while keeping the nested
 * ad-asset package available for channel adapters.
 */
export function adPackageFromStoredJson(raw: unknown): AdAssetPackage | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.kind === 'skill-asset-pack' && obj.assets) {
    return parseAdAssetPackage(obj.assets);
  }
  return parseAdAssetPackage(raw);
}
