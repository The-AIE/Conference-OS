/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared types for the promotions module foundation (#436 / B44).
 *
 * The export package shape is intentionally stable so channel adapters
 * (Meta #438, Google/LinkedIn later) and the skills library (#437) can
 * consume stored assets without re-deriving copy or UTMs.
 */

/** Prebuilt campaign intents organizers pick when generating assets. */
export const CAMPAIGN_INTENTS = [
  'early_bird',
  'speaker_announcement',
  'track_spotlight',
  'sponsor_thank_you',
  'last_chance',
  'cfp_open',
  'general',
  'custom',
] as const;

export type CampaignIntent = (typeof CAMPAIGN_INTENTS)[number];

/** Public landing surface the ad should drive traffic to. */
export const LANDING_TARGETS = ['register', 'cfp', 'event'] as const;
export type LandingTarget = (typeof LANDING_TARGETS)[number];

/**
 * Soft channel packaging hint for copy/UTM shape (#1219).
 * Selecting a hint does not create or push campaigns on Meta/Google/LinkedIn.
 * The promotions page produces downloadable ad asset packages only — organizers
 * paste them into the ad platform tools themselves.
 */
export const CHANNEL_HINTS = ['meta', 'google', 'linkedin', 'generic'] as const;
export type ChannelHint = (typeof CHANNEL_HINTS)[number];

export interface AdUtmParams {
  source: string;
  medium: string;
  campaign: string;
  content?: string;
  term?: string;
}

export interface AdCopyVariant {
  headline: string;
  body: string;
  cta: string;
}

export interface AdCreativeAsset {
  /** Resolved image URL when generation (or placeholder) succeeds. */
  imageUrl: string | null;
  /** Prompt used / planned for the creative generator. */
  imagePrompt: string;
  alt: string;
  /** Where the image came from — adapters should prefer imageUrl. */
  provider: 'nano-banana' | 'placeholder' | 'catalog-plan';
}

export interface AdAssetVariant {
  index: number;
  copy: AdCopyVariant;
  creative: AdCreativeAsset | null;
  /** Fully UTM-tagged absolute landing URL. */
  landingUrl: string;
  utm: AdUtmParams;
}

/**
 * Versioned export package. Bump `version` only on breaking shape changes.
 * Skills library and channel adapters should consume this document.
 */
export interface AdAssetPackage {
  version: 1;
  kind: 'ad-asset-package';
  event: {
    id: string;
    slug: string;
    name: string;
  };
  intent: CampaignIntent | string;
  landingTarget: LandingTarget;
  channelHint: ChannelHint;
  variants: AdAssetVariant[];
  generatedAt: string;
  /** Optional DB id when the package was persisted. */
  assetSetId?: string;
}

export interface EventAdContext {
  id: string;
  slug: string;
  name: string;
  description?: string | null;
  startDate: Date | string;
  endDate: Date | string;
  timezone?: string | null;
  hashtag?: string | null;
  websiteUrl?: string | null;
  speakers?: Array<{ name: string; title?: string | null }>;
  ticketSummary?: string | null;
  venueCity?: string | null;
  venueState?: string | null;
  /** Optional program tracks for track-spotlight playbooks (#437). */
  tracks?: Array<{ name: string; description?: string | null }>;
  /** Optional sponsors for sponsor thank-you playbooks (#437). */
  sponsors?: Array<{ companyName: string; tierName?: string | null }>;
  ticketSaleOpen?: boolean | null;
  cfpOpen?: boolean | null;
  /** Event theme primary (hex). Used for promo creative palette. */
  themePrimaryColor?: string | null;
  /** Event theme accent (hex). Used for promo creative palette. */
  themeAccentColor?: string | null;
  /** Event theme dark background (hex). Used for promo creative palette. */
  themeDarkBg?: string | null;
}

export function isCampaignIntent(value: string): value is CampaignIntent {
  return (CAMPAIGN_INTENTS as readonly string[]).includes(value);
}

export function isLandingTarget(value: string): value is LandingTarget {
  return (LANDING_TARGETS as readonly string[]).includes(value);
}

export function isChannelHint(value: string): value is ChannelHint {
  return (CHANNEL_HINTS as readonly string[]).includes(value);
}

export function intentLabel(intent: CampaignIntent | string): string {
  switch (intent) {
    case 'early_bird':
      return 'Early bird';
    case 'speaker_announcement':
      return 'Speaker announcement';
    case 'track_spotlight':
      return 'Track spotlight';
    case 'sponsor_thank_you':
      return 'Sponsor thank-you';
    case 'last_chance':
      return 'Last chance';
    case 'cfp_open':
      return 'CFP open';
    case 'general':
      return 'General awareness';
    case 'custom':
      return 'Custom';
    default:
      return String(intent).replace(/_/g, ' ');
  }
}
