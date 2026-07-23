/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #453: attendee directory browse + search (read surface).
 *
 * Builds on DirectoryProfile (#442): only `visible === true` profiles, and
 * search/filter runs against **projected** public fields so hidden name /
 * company / interests never match or leak into HTML/JSON/search.
 */

import {
  directoryListingWhere,
  listPublicDirectoryCards,
  projectPublicDirectoryCard,
  type DirectoryProfileDb,
  type DirectoryPublicCard,
} from '@/lib/directory-profile';

export type { DirectoryPublicCard };

export type DirectoryBrowseQuery = {
  /** Free-text search over projected name, company, and interests only. */
  q?: string | null;
  take?: number;
};

export type DirectoryBrowseResult = {
  cards: DirectoryPublicCard[];
  /** Total visible cards before search filter (for empty-state vs no-match). */
  totalVisible: number;
  query: string;
};

const DEFAULT_TAKE = 200;
const MAX_TAKE = 500;
const MAX_QUERY_LEN = 120;

/**
 * Normalize user search input. Empty / whitespace → "".
 */
export function normalizeDirectoryQuery(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, MAX_QUERY_LEN);
}

/**
 * Whether a projected public card matches the query.
 * Only looks at fields that survived projection (non-null):
 * - displayName (name visibility)
 * - company (company visibility)
 * - title (optional; often useful with company)
 * - interests[] (interests visibility)
 *
 * Hidden fields are null on the card and therefore cannot match.
 * Never consults email, phone, or raw registration rows.
 */
export function cardMatchesDirectoryQuery(
  card: DirectoryPublicCard,
  query: string
): boolean {
  const q = normalizeDirectoryQuery(query).toLowerCase();
  if (!q) return true;

  if (card.displayName?.toLowerCase().includes(q)) return true;
  if (card.company?.toLowerCase().includes(q)) return true;
  if (card.title?.toLowerCase().includes(q)) return true;
  if (card.interests?.some((tag) => tag.toLowerCase().includes(q))) {
    return true;
  }
  return false;
}

/**
 * Filter and sort projected cards for the browse UI.
 * Pure function for unit tests — no DB access.
 */
export function filterDirectoryCards(
  cards: DirectoryPublicCard[],
  query?: string | null
): DirectoryPublicCard[] {
  const q = normalizeDirectoryQuery(query);
  const filtered = q
    ? cards.filter((card) => cardMatchesDirectoryQuery(card, q))
    : [...cards];

  // Stable A–Z by display name; nameless opted-in cards last, stable by id.
  return filtered.sort((a, b) => {
    const an = a.displayName?.toLowerCase() ?? '';
    const bn = b.displayName?.toLowerCase() ?? '';
    if (an && bn) return an.localeCompare(bn);
    if (an && !bn) return -1;
    if (!an && bn) return 1;
    return a.registrationId.localeCompare(b.registrationId);
  });
}

/**
 * Server-side browse: load visible profiles, project fields, then filter
 * by query on projected values only.
 */
export async function browsePublicDirectory(
  eventId: string,
  db: DirectoryProfileDb,
  options: DirectoryBrowseQuery & {
    viewerMutualRegistrationIds?: Set<string>;
  } = {}
): Promise<DirectoryBrowseResult> {
  const query = normalizeDirectoryQuery(options.q);
  const take = Math.min(
    Math.max(options.take ?? DEFAULT_TAKE, 1),
    MAX_TAKE
  );

  const cards = await listPublicDirectoryCards(eventId, db, {
    take,
    viewerMutualRegistrationIds: options.viewerMutualRegistrationIds,
  });

  return {
    cards: filterDirectoryCards(cards, query),
    totalVisible: cards.length,
    query,
  };
}

/**
 * Defense-in-depth: strip any accidental email/phone keys from a card
 * before serialization to the client. Projection should already omit them.
 */
export function sanitizeCardForClient(
  card: DirectoryPublicCard
): DirectoryPublicCard {
  return {
    registrationId: card.registrationId,
    displayName: card.displayName,
    photoUrl: card.photoUrl,
    company: card.company,
    title: card.title,
    bio: card.bio,
    interests: card.interests,
    socials: card.socials
      ? {
          xHandle: card.socials.xHandle,
          linkedinUrl: card.socials.linkedinUrl,
          websiteUrl: card.socials.websiteUrl,
          githubUrl: card.socials.githubUrl,
        }
      : null,
    contactAllowed: card.contactAllowed === true,
  };
}

/** Re-export listing where clause for callers that compose Prisma queries. */
export { directoryListingWhere, projectPublicDirectoryCard };
