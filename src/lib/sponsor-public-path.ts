/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { slugify } from '@/lib/slug';

/** Public booth pages: /sponsors for sponsors, /partners for community and media partners (#27). */
export type SponsorPathSection = 'sponsors' | 'partners';

/**
 * Public booth paths for an event's sponsors, keyed by EventSponsor id. A
 * company-name slug keeps marketing URLs readable, but the resolver tries a
 * CUID-shaped segment as an id first and then matches the slug against the
 * event's sponsors, so a slug is used only when it is non-empty, unique
 * among `rows`, not CUID-shaped, and not any row's id. Otherwise the path
 * uses the EventSponsor id, which always resolves to exactly one page.
 * Pass every sponsor the resolver could match, not only the ones shown.
 */
export function uniqueSponsorPaths(
  eventSlug: string,
  rows: Array<{ id: string; companyName: string }>,
  section: SponsorPathSection = 'sponsors'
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
      return [row.id, `/events/${eventSlug}/${section}/${usable ? slug : row.id}`];
    })
  );
}

/** {@link uniqueSponsorPaths} under /partners. */
export function uniquePartnerPaths(
  eventSlug: string,
  rows: Array<{ id: string; companyName: string }>
): Map<string, string> {
  return uniqueSponsorPaths(eventSlug, rows, 'partners');
}

/** True when a route segment looks like a Prisma CUID (legacy links). */
export function looksLikeCuid(segment: string): boolean {
  return /^c[a-z0-9]{20,}$/i.test(segment);
}
