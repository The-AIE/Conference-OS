/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Pure presentation helpers for public EventCard surfaces (#831).
 * Keeps type-chip / location / primary-CTA decisions out of React so unit
 * tests can exercise SHIPPED logic without mounting components.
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
 * Visible primary action label on the card footer.
 * - Pre-platform imports (empty native data + external website) → View Recap
 * - Upcoming native events → type-aware register CTA (Register / RSVP / …)
 * - Past / archive with session replays → Watch replays (#915)
 * - Past / archive → View Event
 */
export function eventCardPrimaryActionLabel(input: {
  isPreplatformImport: boolean;
  isUpcoming: boolean;
  eventType: string | null | undefined;
  isPast?: boolean;
  /** #915: past event has at least one published session with a recording URL. */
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
 * #915 — true when a past archive card should surface the "Watch replays"
 * badge/CTA. Requires at least one published session with a non-empty
 * recording URL (Session.recordingUrl and/or VirtualSession.recordingUrl).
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
 * #918 — homepage / directory cards render Event.bannerUrl as the per-event
 * feature image. Blank or whitespace-only values fall through to the
 * typographic placeholder in the card.
 *
 * A base64 banner would be inlined into the page HTML. When the event slug
 * is known, point at the route that serves an allowlisted data URI as a
 * cacheable image instead.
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
