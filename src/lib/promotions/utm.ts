/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { publicAppUrl } from '@/lib/public-app-url';
import type {
  AdUtmParams,
  CampaignIntent,
  ChannelHint,
  LandingTarget,
} from './types';

/** Default paid-medium for channel adapters until a channel overrides it. */
export const DEFAULT_AD_UTM_MEDIUM = 'paid';

/**
 * Map channel hint → utm_source for consistent attribution across Meta /
 * Google / LinkedIn adapters and the existing traffic analytics stack.
 */
export function utmSourceForChannel(channel: ChannelHint): string {
  switch (channel) {
    case 'meta':
      return 'meta';
    case 'google':
      return 'google';
    case 'linkedin':
      return 'linkedin';
    case 'generic':
    default:
      return 'promotions';
  }
}

/**
 * Build a stable utm_campaign slug from event + intent.
 * Example: all-things-ai-2027_early_bird
 */
export function buildUtmCampaign(
  eventSlug: string,
  intent: CampaignIntent | string
): string {
  const slug = eventSlug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const intentPart = String(intent)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${slug || 'event'}_${intentPart || 'general'}`;
}

export function publicPathForLanding(
  eventSlug: string,
  landingTarget: LandingTarget
): string {
  const encoded = encodeURIComponent(eventSlug);
  switch (landingTarget) {
    case 'register':
      return `/events/${encoded}/register`;
    case 'cfp':
      return `/events/${encoded}/cfp`;
    case 'event':
    default:
      return `/events/${encoded}`;
  }
}

export function buildAdUtmParams(input: {
  channel: ChannelHint;
  eventSlug: string;
  intent: CampaignIntent | string;
  /** Variant index → utm_content for creative A/B. */
  content?: string;
  term?: string;
  /** Optional override of utm_source (defaults from channel). */
  source?: string;
  medium?: string;
  campaign?: string;
}): AdUtmParams {
  return {
    source: input.source ?? utmSourceForChannel(input.channel),
    medium: input.medium ?? DEFAULT_AD_UTM_MEDIUM,
    campaign:
      input.campaign ?? buildUtmCampaign(input.eventSlug, input.intent),
    ...(input.content ? { content: input.content } : {}),
    ...(input.term ? { term: input.term } : {}),
  };
}

/**
 * Attach UTM query params to a path or absolute URL. Existing utm_* keys
 * are overwritten so organizers always get the module's consistent tags.
 */
export function applyUtmToUrl(
  baseUrl: string,
  utm: AdUtmParams
): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    // Relative path — resolve against public origin.
    url = new URL(baseUrl.startsWith('/') ? baseUrl : `/${baseUrl}`, publicAppUrl('/'));
  }

  url.searchParams.set('utm_source', utm.source);
  url.searchParams.set('utm_medium', utm.medium);
  url.searchParams.set('utm_campaign', utm.campaign);
  if (utm.content) {
    url.searchParams.set('utm_content', utm.content);
  } else {
    url.searchParams.delete('utm_content');
  }
  if (utm.term) {
    url.searchParams.set('utm_term', utm.term);
  } else {
    url.searchParams.delete('utm_term');
  }
  return url.toString();
}

export function buildAdLandingUrl(input: {
  eventSlug: string;
  landingTarget: LandingTarget;
  utm: AdUtmParams;
  /** Optional absolute origin override (tests). */
  origin?: string;
}): string {
  const path = publicPathForLanding(input.eventSlug, input.landingTarget);
  const base = input.origin
    ? new URL(path, input.origin.endsWith('/') ? input.origin : `${input.origin}/`).toString()
    : publicAppUrl(path);
  return applyUtmToUrl(base, input.utm);
}

/** Validate that a landing URL carries the three required UTM keys. */
export function hasRequiredUtm(url: string): boolean {
  try {
    const parsed = new URL(url);
    return Boolean(
      parsed.searchParams.get('utm_source') &&
        parsed.searchParams.get('utm_medium') &&
        parsed.searchParams.get('utm_campaign')
    );
  } catch {
    return false;
  }
}
