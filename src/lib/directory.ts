/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Browse only visible directory profiles and search only their projected public fields. Hidden
 * names, companies, and interests must neither match searches nor leak into HTML or JSON.
 */

import { ACTIVE_ATTENDEE_STATUSES } from '@/lib/registrations/active-attendee';
import { eventMemberAllows, getEventMemberAccess } from '@/lib/event-member';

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
    return a.profileId.localeCompare(b.profileId);
  });
}

/**
 * Confirmed event registrant or event management staff required to browse.
 * A missing subject must never return cards (cannot-evaluate is not a listing).
 */
export type DirectoryBrowseViewer = {
  subjectId: string;
};

/**
 * Server-side browse: load visible profiles, project fields, then filter
 * by query on projected values only. Recheck event registration or staff access
 * before loading any cards; a signed-in subject alone grants no access.
 */
export async function browseDirectory(
  eventId: string,
  db: DirectoryProfileDb,
  options: DirectoryBrowseQuery & {
    viewer: DirectoryBrowseViewer | null;
  }
): Promise<DirectoryBrowseResult> {
  const query = normalizeDirectoryQuery(options.q);
  const take = Math.min(
    Math.max(options.take ?? DEFAULT_TAKE, 1),
    MAX_TAKE
  );

  if (!options.viewer?.subjectId) {
    return { cards: [], totalVisible: 0, query };
  }

  const registration = await db.registration.findFirst({
    where: { eventId, clerkUserId: options.viewer.subjectId, status: { in: ACTIVE_ATTENDEE_STATUSES } },
    select: { id: true },
  });
  if (!registration) {
    const access = await getEventMemberAccess(eventId);
    if (
      access?.clerkUserId !== options.viewer.subjectId ||
      !eventMemberAllows(access, 'event:manage')
    ) {
      return { cards: [], totalVisible: 0, query };
    }
  }

  const cards = await listPublicDirectoryCards(eventId, db, {
    take,
    viewerRegistrationId: registration?.id,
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
    profileId: card.profileId,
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
