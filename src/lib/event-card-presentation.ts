/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep event-card type, location, and action decisions in pure helpers so tests can exercise the
 * rendered behavior without mounting React.
 */

import {
  getEventTypeCapabilities,
  getEventTypeLabel,
} from '@/lib/event-type';

export type EventCardVenueInput = {
  name: string;
  city: string;
  state: string;
};

/**
 * Chip label for an event card.
 * Default: human event-type label (Conference, Meetup, …).
 * When `useTypeChip` is explicitly false, fall back to raw status if provided.
 */
export function eventCardTypeChipLabel(
  eventType: string | null | undefined,
  status?: string | null,
  options?: { useTypeChip?: boolean }
): string {
  const useTypeChip = options?.useTypeChip !== false;
  if (useTypeChip) {
    return getEventTypeLabel(eventType);
  }
  if (status) return status;
  return getEventTypeLabel(eventType);
}

/**
 * MapPin row label. When the event has no venue, surface "Online" so virtual
 * and venue-less events still show a location row (directory swap regression).
 */
export function eventCardLocationLabel(
  venue: EventCardVenueInput | null | undefined
): string | null {
  if (!venue) return 'Online';
  const parts = [venue.name, venue.city, venue.state]
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean);
  if (parts.length === 0) return 'Online';
  return parts.join(', ');
}

/**
 * Use View Recap for pre-platform imports and the event-type registration label for upcoming native
 * events. Past events offer Watch replays when recordings exist, otherwise View Event.
 */
export function eventCardPrimaryActionLabel(input: {
  isPreplatformImport: boolean;
  isUpcoming: boolean;
  eventType: string | null | undefined;
  isPast?: boolean;
  /** Whether the past event has a published session with a recording URL. */
  hasReplays?: boolean;
}): string {
  if (input.isPreplatformImport) return 'View Recap';
  const isPast = input.isPast === true || !input.isUpcoming;
  if (!isPast && input.isUpcoming) {
    return getEventTypeCapabilities(input.eventType).registerCtaLabel;
  }
  if (isPast && input.hasReplays) return 'Watch replays';
  return 'View Event';
}

/**
 * Expose replay actions only when a past event has at least one published session recording,
 * including virtual-session recordings.
 */
export function eventCardHasReplays(input: {
  replaySessionCount?: number | null;
}): boolean {
  return (input.replaySessionCount ?? 0) > 0;
}

/**
 * Exact `data:image/<type>;base64,...` form the public banner route will
 * serve. Other spellings (parameters, svg, non-images) stay as stored and
 * are not rewritten onto that route, which would 404 them.
 */
export const CACHEABLE_EVENT_BANNER_DATA_URI =
  /^data:(image\/(?:png|jpe?g|webp|gif|avif));base64,([A-Za-z0-9+/=\s]+)$/i;

/**
 * Use the event banner as its feature image, falling back to a typographic placeholder when blank.
 * Route allowlisted data URIs through the cacheable banner endpoint when a slug is known to avoid
 * embedding base64 data in page HTML.
 */
export function eventCardFeatureImageUrl(event: {
  bannerUrl?: string | null;
  slug?: string | null;
}): string | null {
  const url = event.bannerUrl?.trim();
  if (!url) return null;
  const slug = event.slug?.trim();
  if (slug && CACHEABLE_EVENT_BANNER_DATA_URI.test(url)) {
    return `/api/events/${encodeURIComponent(slug)}/banner`;
  }
  return url;
}
