/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { slugify } from '@/lib/slug';

/**
 * Public booth path for an event sponsor. Uses a company-name slug instead
 * of the raw EventSponsor CUID so marketing URLs stay readable.
 * Legacy CUID URLs still resolve in the detail page.
 */
export function publicSponsorPath(
  eventSlug: string,
  companyName: string
): string {
  return `/events/${eventSlug}/sponsors/${slugify(companyName)}`;
}

/**
 * Public page for a community or media partner (#27). Same booth page as a
 * sponsor, served under /partners so the URL matches what partners share.
 */
export function publicPartnerPath(
  eventSlug: string,
  companyName: string
): string {
  return `/events/${eventSlug}/partners/${slugify(companyName)}`;
}

/** True when a route segment looks like a Prisma CUID (legacy links). */
export function looksLikeCuid(segment: string): boolean {
  return /^c[a-z0-9]{20,}$/i.test(segment);
}
