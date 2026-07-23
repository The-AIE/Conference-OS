/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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

/** True when a route segment looks like a Prisma CUID (legacy links). */
export function looksLikeCuid(segment: string): boolean {
  return /^c[a-z0-9]{20,}$/i.test(segment);
}
