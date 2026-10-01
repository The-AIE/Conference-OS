/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #2104: when the hero's primary button is this event's own save-the-date
 * page, the hero renders the inline block instead of that button.
 *
 * Inline only for an exact match:
 * - `/events/<slug>/save-the-date`
 * - the same path on `publicOrigin`, with no username, password, query, or hash
 *
 * A trailing slash, query, hash, different path, or different origin stays a
 * button. No CTA stays none. The caller passes whichever primary the hero
 * actually renders (pre-sale owner CTA or campaign-phase primary). Label is
 * not consulted — a register CTA does not match because its href does not.
 */

import {
  eventCalendarLinks,
  type EventCalendarLinks,
  type EventCalendarSource,
} from '@/lib/event-calendar';

export type HeroPrimaryCtaRef = {
  readonly href: string;
};

export type HeroPrimaryCtaMode = 'inline' | 'button' | 'none';

export function saveTheDatePath(eventSlug: string): string {
  return `/events/${eventSlug}/save-the-date`;
}

export function isExactSaveTheDateHref(
  href: string,
  eventSlug: string,
  publicOrigin: string,
): boolean {
  const path = saveTheDatePath(eventSlug);
  if (href === path) return true;

  let origin: URL;
  let target: URL;
  try {
    origin = new URL(publicOrigin);
    target = new URL(href);
  } catch {
    return false;
  }
  if (target.username || target.password) return false;
  if (target.origin !== origin.origin) return false;
  if (target.search !== '' || target.hash !== '') return false;
  return target.pathname === path;
}

export function decideHeroPrimaryCta(input: {
  cta: HeroPrimaryCtaRef | null;
  eventSlug: string | null | undefined;
  publicOrigin: string;
}): HeroPrimaryCtaMode {
  if (!input.cta) return 'none';
  if (!input.eventSlug) return 'button';
  return isExactSaveTheDateHref(input.cta.href, input.eventSlug, input.publicOrigin)
    ? 'inline'
    : 'button';
}

/** Same links as the save-the-date page, including its DRAFT hide rule. */
export function heroCalendarLinks(
  event: EventCalendarSource,
  origin: string,
): EventCalendarLinks | null {
  if (event.status === 'DRAFT') return null;
  return eventCalendarLinks(event, origin);
}
