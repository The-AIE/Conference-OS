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
 * Two rules this module exists to keep:
 *
 *   1. Backwards compatibility. An install with no HomepageSection rows gets
 *      DEFAULT_SECTION_ORDER, which is exactly today's page. Adopting the
 *      registry is opt-in per tenant, so shipping this changes nothing until
 *      somebody writes rows.
 *
 *   2. Absence is a first-class state. A missing table, a database error, an
 *      unknown enum value or an unparseable config degrades to "render less",
 *      never to a 500 and never to an empty shell. Same posture as
 *      loadHomepageData(), for the same reason.
 */

import { createLogger } from '@/lib/logger';
import { prisma } from '@/lib/db';
import { HomepageSectionType } from '@prisma/client';

const log = createLogger('lib-homepage-sections');

/**
 * The page as it renders today, in source order. Used verbatim when a tenant
 * has no rows, so this module is inert until somebody opts in.
 */
export const DEFAULT_SECTION_ORDER: HomepageSectionType[] = [
  HomepageSectionType.HERO,
  HomepageSectionType.EVENTS_DIRECTORY,
  HomepageSectionType.SIZZLE_REEL,
  HomepageSectionType.SPONSORSHIP,
  HomepageSectionType.SPEAKERS,
  HomepageSectionType.NEWSLETTER,
  HomepageSectionType.CONTACT,
];

export interface ResolvedSection {
  /** Stable per-organization slug. Synthetic for defaults: `default:HERO`. */
  key: string;
  type: HomepageSectionType;
  orderIndex: number;
  /** Always an object, never null, so callers can read fields without guarding. */
  config: Record<string, unknown>;
  /** True when this came from DEFAULT_SECTION_ORDER rather than a row. */
  isDefault: boolean;
}

function defaults(): ResolvedSection[] {
  return DEFAULT_SECTION_ORDER.map((type, i) => ({
    key: `default:${type}`,
    type,
    orderIndex: i,
    config: {},
    isDefault: true,
  }));
}

/** A config that is not a plain object is dropped rather than trusted. */
function readConfig(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/**
 * Visible sections for an organization, ordered. Falls back to
 * DEFAULT_SECTION_ORDER when the organization has no rows, and on any
 * database failure — the homepage must degrade, not 500.
 */
export async function loadHomepageSections(organizationId: string | null | undefined): Promise<ResolvedSection[]> {
  if (!organizationId) return defaults();

  try {
    // Deliberately NOT filtered by isVisible in the query. Two states have to
    // stay distinguishable, and they mean opposite things:
    //
    //   no rows at all         -> this tenant has not adopted the registry,
    //                             so fall back to today's page
    //   rows, all hidden       -> this tenant HAS adopted it and turned
    //                             everything off, so render nothing
    //
    // Filtering in the query collapses the second into the first, and a
    // tenant who hides every section gets the full default homepage instead
    // — the failure inverts, which is the worst way for it to break.
    const rows = await prisma.homepageSection.findMany({
      where: { organizationId },
      orderBy: [{ orderIndex: 'asc' }, { key: 'asc' }],
    });

    if (rows.length === 0) return defaults();

    // An unknown enum value can reach us from a newer branch's database.
    // Skip it rather than rendering a block this build cannot draw.
    const known = new Set<string>(Object.values(HomepageSectionType));

    return rows
      .filter((row) => row.isVisible && known.has(row.type as unknown as string))
      .map((row) => ({
        key: row.key,
        type: row.type,
        orderIndex: row.orderIndex,
        config: readConfig(row.config),
        isDefault: false,
      }));
  } catch (error) {
    log.warn('homepage section load failed, using default order', {
      code: typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'unknown',
    });
    return defaults();
  }
}

/** True when `type` is in the resolved set. For call sites that ask "should I render X?". */
export function hasSection(sections: ResolvedSection[], type: HomepageSectionType): boolean {
  return sections.some((s) => s.type === type);
}

/** The resolved section for `type`, or null. Multiple rows of a type return the first by order. */
export function findSection(sections: ResolvedSection[], type: HomepageSectionType): ResolvedSection | null {
  return sections.find((s) => s.type === type) ?? null;
}
