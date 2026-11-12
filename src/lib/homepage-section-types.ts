/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Pure homepage-section type registry.
 *
 * Keep this module free of Prisma and `server-only`: public resolution,
 * organizer validation, and one-shot import tooling all need the same
 * authoritative allow-list without copying it into a second trust boundary.
 */
export const HOMEPAGE_SECTION_TYPES = [
  'HERO',
  'AUDIENCE_BAND',
  'PHOTO_COLLAGE',
  'TESTIMONIALS',
  'SPEAKERS',
  'MANIFESTO',
  'PLACE',
  'COMMITMENT',
  'TRACKS',
  'PROGRAM_DAYS',
  'TICKETS',
  'SPONSOR_MARQUEE',
  'SPONSORSHIP',
  'EVENTS_DIRECTORY',
  'SIZZLE_REEL',
  'NEWS',
  'NEWSLETTER',
  'CONTACT',
  'SITE_DIRECTORY',
  'SCROLL_SET_PIECE',
  'SESSION_LIBRARY',
  'HOME_HERO',
  'TRACK_RECORD',
  'NEXT_UP',
] as const;

export type HomepageSectionType = (typeof HOMEPAGE_SECTION_TYPES)[number];

export const MIN_HOMEPAGE_SECTION_KEY_LENGTH = 1;
export const MAX_HOMEPAGE_SECTION_KEY_LENGTH = 64;
export const HOMEPAGE_SECTION_KEY_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

const KNOWN_TYPES: ReadonlySet<string> = new Set(HOMEPAGE_SECTION_TYPES);

export function isHomepageSectionType(
  value: unknown,
): value is HomepageSectionType {
  return typeof value === 'string' && KNOWN_TYPES.has(value);
}
