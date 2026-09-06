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
  'SESSION_LIBRARY',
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
  readonly key: string;
  readonly type: HomepageSectionType;
  readonly orderIndex: number;
  /** Always a plain object with a null prototype, so callers can read fields unguarded. */
  readonly config: Record<string, unknown>;
  /** True when this came from DEFAULT_SECTION_ORDER rather than a row. */
  readonly isDefault: boolean;
}

/** A recognized registry candidate, retained even when its stored row is hidden. */
export interface HomepageSectionCandidate extends ResolvedSection {
  readonly isVisible: boolean;
}

export type HomepageSectionSnapshotStatus =
  | 'unadopted'
  | 'adopted'
  | 'query-failure';

/**
 * One registry read, suitable for resolving several candidate campaign phases.
 *
 * `invalidRowCount` prevents an adopted registry made only of newer, unknown
 * section types from being mistaken for an organization that never adopted
 * the registry. Unknown rows themselves never escape this boundary.
 */
export interface HomepageSectionSnapshot {
  readonly status: HomepageSectionSnapshotStatus;
  readonly sections: readonly HomepageSectionCandidate[];
  readonly invalidRowCount: number;
}

/** Structurally accepts a resolved campaign phase without importing campaign code. */
export interface HomepageSectionVisibilityOverlay {
  readonly showKeys?: readonly string[];
  readonly hideKeys?: readonly string[];
}

function defaultCandidates(): readonly HomepageSectionCandidate[] {
  return Object.freeze(
    DEFAULT_SECTION_ORDER.map((type, index) =>
      Object.freeze({
        key: `default:${type}`,
        type,
        orderIndex: index,
        config: readConfig(null),
        isDefault: true,
        isVisible: true,
      }),
    ),
  );
}

/**
 * A config that is not a plain object is dropped rather than trusted.
 *
 * Returns a deeply immutable copy on null-prototype objects, with the three
 * prototype-chain keys removed at every depth. The value arrives from the
 * database as parsed JSON and is later spread into renderer defaults;
 * `{ "__proto__": {...} }` in a JSONB column would otherwise become prototype
 * pollution at the merge site rather than here, which is a nasty place to
 * discover it.
 */
function readConfig(value: unknown): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return Object.freeze(out);
  }

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    out[key] = readConfigValue(entry);
  }
  return Object.freeze(out);
}

function readConfigValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return Object.freeze(value.map(readConfigValue));
  }
  if (value && typeof value === 'object') {
    return readConfig(value);
  }
  return value;
}

function snapshot(
  status: HomepageSectionSnapshotStatus,
  sections: readonly HomepageSectionCandidate[],
  invalidRowCount = 0,
): HomepageSectionSnapshot {
  return Object.freeze({
    status,
    sections: Object.freeze([...sections]),
    invalidRowCount,
  });
}

function immutableCandidate(input: {
  key: string;
  type: HomepageSectionType;
  orderIndex: number;
  config: unknown;
  isDefault: boolean;
  isVisible: boolean;
}): HomepageSectionCandidate {
  return Object.freeze({
    key: input.key,
    type: input.type,
    orderIndex: input.orderIndex,
    config: readConfig(input.config),
    isDefault: input.isDefault,
    isVisible: input.isVisible,
  });
}

/**
 * All recognized section candidates for an organization, in registry order.
 *
 * This read intentionally retains hidden rows. A campaign phase can therefore
 * test several overlays against this one snapshot without querying again.
 */
export async function loadHomepageSectionSnapshot(
  organizationId: string | null | undefined,
): Promise<HomepageSectionSnapshot> {
  if (!organizationId) return snapshot('unadopted', defaultCandidates());

  try {
    // Deliberately NOT filtered by isVisible in the query: filtering here
    // collapses "adopted and hid everything" into "never adopted", and the
    // tenant who hid every section would get the full default page instead.
    const rows = await prisma.homepageSection.findMany({
      where: { organizationId },
      orderBy: [{ orderIndex: 'asc' }, { key: 'asc' }],
      take: MAX_SECTIONS,
    });

    if (rows.length === 0) {
      return snapshot('unadopted', defaultCandidates());
    }

    const candidates: HomepageSectionCandidate[] = [];
    let unrecognised = 0;

    for (const row of rows) {
      if (!isHomepageSectionType(row.type)) {
        unrecognised += 1;
        continue;
      }
      candidates.push(immutableCandidate({
        key: row.key,
        type: row.type,
        orderIndex: row.orderIndex,
        config: row.config,
        isDefault: false,
        isVisible: row.isVisible,
      }));
    }

    if (unrecognised > 0) {
      // Expected during a rolling deploy: a newer instance wrote a block type
      // this build cannot draw. Skipping is correct; falling back is not.
      log.warn('skipped unrecognised homepage section types', { organizationId, unrecognised });
    }

    return snapshot('adopted', candidates, unrecognised);
  } catch (error) {
    log.warn('homepage section load failed, using default order', {
      code:
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code: unknown }).code)
          : 'unknown',
    });
    return snapshot('query-failure', defaultCandidates());
  }
}

/**
 * Resolve one phase's show/hide overlay against an already loaded snapshot.
 *
 * An overlay only changes candidates which already exist. Stored candidates
 * can be shown or hidden, with hide taking precedence. An unadopted synthetic
 * default can only be hidden. A query-failure snapshot remains the unchanged
 * safety fallback rather than being mistaken for an unadopted tenant.
 *
 * The returned plan and every value reachable through it are fresh and frozen;
 * applying one candidate phase can never mutate the cached registry snapshot
 * used to evaluate another.
 */
export function applyHomepageSectionVisibility(
  registry: HomepageSectionSnapshot,
  overlay: HomepageSectionVisibilityOverlay = {},
): readonly ResolvedSection[] {
  const hideKeys =
    registry.status === 'query-failure'
      ? new Set<string>()
      : new Set(overlay.hideKeys ?? []);
  const showKeys =
    registry.status === 'adopted'
      ? new Set(overlay.showKeys ?? [])
      : new Set<string>();
  const plan: ResolvedSection[] = [];

  for (const section of registry.sections) {
    if (hideKeys.has(section.key)) continue;
    if (!section.isVisible && !showKeys.has(section.key)) continue;

    plan.push(
      Object.freeze({
        key: section.key,
        type: section.type,
        orderIndex: section.orderIndex,
        config: readConfig(section.config),
        isDefault: section.isDefault,
      }),
    );
  }

  return Object.freeze(plan);
}

/**
 * Compatibility loader for existing callers. It performs the same one query
 * and returns only the visible resolved sections as before.
 */
export async function loadHomepageSections(
  organizationId: string | null | undefined,
): Promise<ResolvedSection[]> {
  const registry = await loadHomepageSectionSnapshot(organizationId);
  return [...applyHomepageSectionVisibility(registry)];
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
