/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Parse `sponsors+<event-slug>@<receiving-domain>` recipient aliases (#1745).
 * These are operator-facing routing addresses, not customer-facing mailboxes.
 */

import { normalizeEmail, parseFromHeader } from '@/lib/support/parse';

const SPONSORS_PLUS_LOCAL = /^sponsors\+([a-z0-9](?:[a-z0-9-]{0,62}))$/i;

/**
 * Return the event slug encoded in a `sponsors+<slug>` local-part, or null.
 * Does not look up the Event — callers resolve the slug.
 */
export function parseSponsorsPlusEventSlug(
  raw: string | null | undefined,
): string | null {
  const email =
    normalizeEmail(raw) ?? parseFromHeader(raw).email;
  if (!email) return null;
  const at = email.lastIndexOf('@');
  if (at < 1) return null;
  const local = email.slice(0, at);
  const match = SPONSORS_PLUS_LOCAL.exec(local);
  return match ? match[1].toLowerCase() : null;
}

/**
 * First `sponsors+<slug>` hit across To / received_for addresses.
 * Multiple plus-tags that disagree are ignored (caller falls through).
 */
export function firstSponsorsPlusEventSlug(
  toAddresses: readonly string[],
): string | null {
  const slugs = new Set<string>();
  for (const addr of toAddresses) {
    const slug = parseSponsorsPlusEventSlug(addr);
    if (slug) slugs.add(slug);
  }
  if (slugs.size !== 1) return null;
  return [...slugs][0] ?? null;
}
