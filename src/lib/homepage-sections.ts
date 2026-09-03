/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * homepage-sections (#1823): resolves WHICH blocks the public homepage renders
 * and in WHAT ORDER, from data instead of from source.
 *
 * `src/app/(public)/page.tsx` fixed both in its JSX. Every new marketing block
 * meant editing that one file, for every tenant — the same shape of mistake as
 * the era when the page literally WAS allthingsai.org, with names and stats
 * compiled in as string literals.
 *
 * Three rules this module exists to keep.
 *
 * 1. Backwards compatibility. An install with no rows resolves to
 *    DEFAULT_SECTION_ORDER, which is the page as it renders today, so adopting
 *    the registry is opt-in per tenant and shipping this changes nothing.
 *
 * 2. Absence is a first-class state. A missing table, a database error, an
 *    unrecognised type or an unusable config degrades to "render less", never
 *    to a 500 and never to an empty shell.
 *
 * 3. Failures must not invert. The dangerous bug here is not an exception, it
 *    is a fallback that fires when a tenant HAS configured the page — because
 *    "something went slightly wrong" then means "show the full default
 *    homepage instead of theirs". Two states are kept apart deliberately:
 *
 *      no rows at all    -> not adopted        -> DEFAULT_SECTION_ORDER
 *      rows, none usable -> adopted, empty     -> render nothing
 *
 * `type` is a validated string rather than a Postgres enum, which is why the
 * unrecognised-type check below is real rather than decorative: Prisma throws
 * while deserialising an unknown enum value, so a guard downstream of the
 * query would never execute, and one new value on a mixed-version database
 * would send an adopted tenant back to the default page.
 */

import { createLogger } from '@/lib/logger';
import { prisma } from '@/lib/db';

const log = createLogger('lib-homepage-sections');

/** Every block type a renderer in this build knows how to draw. */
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
] as const;

export type HomepageSectionType = (typeof HOMEPAGE_SECTION_TYPES)[number];

const KNOWN_TYPES: ReadonlySet<string> = new Set(HOMEPAGE_SECTION_TYPES);

export function isHomepageSectionType(value: unknown): value is HomepageSectionType {
  return typeof value === 'string' && KNOWN_TYPES.has(value);
}

/**
 * The page as it renders today, in source order, per the section-order comment
 * at the top of `src/app/(public)/page.tsx`:
 *
 *   hero -> events directory -> sizzle reel -> sponsor marquee ->
 *   past speakers -> news -> newsletter -> contact -> site directory
 *
 * Keep this list and that comment in step. Every zero-row tenant renders this,
 * so a wrong entry here silently changes every unadopted homepage.
 */
export const DEFAULT_SECTION_ORDER: readonly HomepageSectionType[] = [
  'HERO',
  'EVENTS_DIRECTORY',
  'SIZZLE_REEL',
  'SPONSOR_MARQUEE',
  'SPEAKERS',
  'NEWS',
  'NEWSLETTER',
  'CONTACT',
  'SITE_DIRECTORY',
];

/** Defensive cap. A homepage with more blocks than this is a data error, not a design. */
const MAX_SECTIONS = 100;

export interface ResolvedSection {
  /** Stable per-organization slug. Synthetic for defaults: `default:HERO`. */
  key: string;
  type: HomepageSectionType;
  orderIndex: number;
  /** Always a plain object with a null prototype, so callers can read fields unguarded. */
  config: Record<string, unknown>;
  /** True when this came from DEFAULT_SECTION_ORDER rather than a row. */
  isDefault: boolean;
}

function defaults(): ResolvedSection[] {
  return DEFAULT_SECTION_ORDER.map((type, index) => ({
    key: `default:${type}`,
    type,
    orderIndex: index,
    config: Object.create(null) as Record<string, unknown>,
    isDefault: true,
  }));
}

/**
 * A config that is not a plain object is dropped rather than trusted.
 *
 * Returns a shallow copy on a null prototype, with the three prototype-chain
 * keys removed. The value arrives from the database as parsed JSON and is later
 * spread into renderer defaults; `{ "__proto__": {...} }` in a JSONB column
 * would otherwise become prototype pollution at the merge site rather than
 * here, which is a nasty place to discover it.
 */
function readConfig(value: unknown): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    out[key] = entry;
  }
  return out;
}

/**
 * Visible, recognised sections for an organization, in order.
 *
 * Falls back to DEFAULT_SECTION_ORDER only when the organization has no rows at
 * all, or when the query itself fails. A tenant whose rows exist but are hidden
 * or unrecognised renders nothing — see rule 3 above.
 */
export async function loadHomepageSections(
  organizationId: string | null | undefined,
): Promise<ResolvedSection[]> {
  if (!organizationId) return defaults();

  try {
    // Deliberately NOT filtered by isVisible in the query: filtering here
    // collapses "adopted and hid everything" into "never adopted", and the
    // tenant who hid every section would get the full default page instead.
    const rows = await prisma.homepageSection.findMany({
      where: { organizationId },
      orderBy: [{ orderIndex: 'asc' }, { key: 'asc' }],
      take: MAX_SECTIONS,
    });

    if (rows.length === 0) return defaults();

    const resolved: ResolvedSection[] = [];
    let unrecognised = 0;

    for (const row of rows) {
      if (!row.isVisible) continue;
      if (!isHomepageSectionType(row.type)) {
        unrecognised += 1;
        continue;
      }
      resolved.push({
        key: row.key,
        type: row.type,
        orderIndex: row.orderIndex,
        config: readConfig(row.config),
        isDefault: false,
      });
    }

    if (unrecognised > 0) {
      // Expected during a rolling deploy: a newer instance wrote a block type
      // this build cannot draw. Skipping is correct; falling back is not.
      log.warn('skipped unrecognised homepage section types', { organizationId, unrecognised });
    }

    return resolved;
  } catch (error) {
    log.warn('homepage section load failed, using default order', {
      code:
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code: unknown }).code)
          : 'unknown',
    });
    return defaults();
  }
}

/** True when `type` is in the resolved set. For call sites asking "should I render X?". */
export function hasSection(sections: readonly ResolvedSection[], type: HomepageSectionType): boolean {
  return sections.some((section) => section.type === type);
}

/**
 * The first resolved section of `type`, or null.
 *
 * "First" is by `orderIndex`, then by `key` as the tie-break — the query's sort,
 * preserved by the loop above. Use the resolved array directly when a type can
 * legitimately repeat (two photo collages); this helper collapses to one.
 */
export function findSection(
  sections: readonly ResolvedSection[],
  type: HomepageSectionType,
): ResolvedSection | null {
  return sections.find((section) => section.type === type) ?? null;
}
