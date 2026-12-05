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
 * Public pages for community and media partners (#27): the sponsor booth page
 * served under /partners. The resolver matches a name slug to the first
 * EventSponsor with that slug, so a slug is used only when it is unique among
 * all of the event's EventSponsors; otherwise the EventSponsor id, which
 * always resolves to exactly one page. The resolver tries a CUID-shaped
 * segment as an id first, so such a slug could open another sponsor's page
 * and is never used.
 */
export function uniquePartnerPaths(
  eventSlug: string,
  rows: Array<{ id: string; companyName: string }>
): Map<string, string> {
  const counts = new Map<string, number>();
  const ids = new Set(rows.map((row) => row.id));
  for (const row of rows) {
    const slug = slugify(row.companyName);
    counts.set(slug, (counts.get(slug) ?? 0) + 1);
  }
  return new Map(
    rows.map((row) => {
      const slug = slugify(row.companyName);
      const usable =
        slug && counts.get(slug) === 1 && !looksLikeCuid(slug) && !ids.has(slug);
      const segment = usable ? slug : row.id;
      return [row.id, `/events/${eventSlug}/partners/${segment}`];
    })
  );
}

/** True when a route segment looks like a Prisma CUID (legacy links). */
export function looksLikeCuid(segment: string): boolean {
  return /^c[a-z0-9]{20,}$/i.test(segment);
}
