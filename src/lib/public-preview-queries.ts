/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


/**
 * Bound public homepage and event overview preview queries at the database. Full directory routes
 * have separate budgets; do not load an unbounded collection and slice it in JavaScript.
 */

import { Prisma } from '@prisma/client';
import { COMMUNITY_PARTNER_TIER_NAME } from '@/lib/community-partners-core';
import { PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES } from '@/lib/public-speaker-people';
import { prisma } from '@/lib/db';
import {
  MAX_SPEAKER_WALL_LIMIT,
  MAX_SPEAKER_WALL_YEARS,
} from '@/lib/homepage-speakers';
import { publicEventSponsorWhere } from '@/lib/public-sponsors';
import {
  isSchedulePublished,
  type ScheduleVisibilityState,
} from '@/lib/schedule-visibility';
import {
  linkedSpeakerProfile,
  resolveSpeakerDisplay,
  soleLinkedAccount,
  speakerSnapshot,
  strictSpeakerNameKey, speakerSqlCaseRules,
  type LinkedSpeakerProfiles,
} from '@/lib/speaker-display';
import { loadLinkedSpeakerProfiles } from '@/lib/speaker-linked-profiles';
import { deduplicateParticipatingOrganizations, hasOrganizationLogo } from '@/lib/participating-organizations';

export const PUBLIC_PREVIEW_BUDGETS = {
  featuredSessions: { shown: 6, fetched: 6 },
  featuredKeynotes: { shown: 6, fetched: 6 },
  featuredSpeakers: { shown: 8, fetched: 8 },
  paidSponsors: { shown: 12, fetched: 12 },
  communityPartners: { shown: 12, fetched: 12 },
  attendeeOrganizations: { shown: 16, fetched: 17 },
  upcomingEvents: { shown: 6, fetched: 7 },
  pastEvents: { shown: 6, fetched: 7 },
  // Allow ten source rows per displayed organization for historical repeats
  // and missing logos. Both limits are explicit; the source sentinel reports
  // incomplete coverage, even when deduplication leaves fewer than 500 entries.
  sitewideSponsors: { shown: 500, fetched: 5001 },
  pastSpeakers: { shown: 12, fetched: 13 },
} as const;

export type PreviewPage<T> = {
  items: T[];
  nextCursor: string | null;
  truncated: boolean;
};

export type PreviewCursor = {
  values: string[];
  id: string;
};

const CURSOR_MAX_LENGTH = 512;

export function encodePreviewCursor(payload: PreviewCursor): string {
  return Buffer.from(
    JSON.stringify({ values: payload.values, id: payload.id }),
    'utf8'
  ).toString('base64url');
}

export function decodePreviewCursor(
  token: string | null | undefined
): PreviewCursor | null {
  if (!token || token.length > CURSOR_MAX_LENGTH) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(token, 'base64url').toString('utf8')
    ) as { values?: unknown; id?: unknown };
    if (typeof parsed.id !== 'string' || !parsed.id || parsed.id.length > 64) {
      return null;
    }
    if (!Array.isArray(parsed.values) || parsed.values.length === 0) {
      return null;
    }
    const values: string[] = [];
    for (const value of parsed.values) {
      if (typeof value !== 'string' && typeof value !== 'number') return null;
      values.push(String(value).slice(0, 200));
    }
    return { values, id: parsed.id };
  } catch {
    return null;
  }
}

export function slicePreviewPage<T>(
  fetched: T[],
  pageSize: number,
  encodeNext: (last: T) => string
): PreviewPage<T> {
  const truncated = fetched.length > pageSize;
  const items = truncated ? fetched.slice(0, pageSize) : fetched;
  const last = items[items.length - 1];
  return {
    items,
    truncated,
    nextCursor: truncated && last !== undefined ? encodeNext(last) : null,
  };
}

/** Prisma fragment matching {@link isCommunityPartnerTier}. */
export function communityPartnerTierWhere(): Prisma.SponsorTierWhereInput {
  return {
    price: 0,
    kind: 'LEVEL',
    name: { equals: COMMUNITY_PARTNER_TIER_NAME, mode: 'insensitive' },
  };
}

export function upcomingEventsOrderBy(): Prisma.EventOrderByWithRelationInput[] {
  return [{ startDate: 'asc' }, { id: 'asc' }];
}

export function pastEventsOrderBy(): Prisma.EventOrderByWithRelationInput[] {
  return [{ startDate: 'desc' }, { id: 'desc' }];
}

export function sitewideSponsorsOrderBy(): Prisma.SponsorOrderByWithRelationInput[] {
  return [{ companyName: 'asc' }, { id: 'asc' }];
}

export function attendeeOrganizationsOrderBy(): Prisma.EventAttendeeOrganizationOrderByWithRelationInput[] {
  return [{ displayOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }];
}

export function paidSponsorsOrderBy(): Prisma.EventSponsorOrderByWithRelationInput[] {
  return [
    { tier: { displayOrder: 'asc' } },
    { sponsor: { companyName: 'asc' } },
    { id: 'asc' },
  ];
}

export function upcomingEventsWhere(now: Date): Prisma.EventWhereInput {
  return { AND: [publicEventListingWhere(), { status: 'PUBLISHED', endDate: { gte: now } }] };
}

export function pastEventsWhere(): Prisma.EventWhereInput {
  return { AND: [publicEventListingWhere(), { status: 'COMPLETED' }] };
}

export function upcomingEventsKeysetWhere(
  cursor: PreviewCursor | null
): Prisma.EventWhereInput | undefined {
  if (!cursor || cursor.values.length < 1) return undefined;
  const startDate = new Date(cursor.values[0]!);
  if (Number.isNaN(startDate.getTime())) return undefined;
  return {
    OR: [
      { startDate: { gt: startDate } },
      { AND: [{ startDate }, { id: { gt: cursor.id } }] },
    ],
  };
}

export function pastEventsKeysetWhere(
  cursor: PreviewCursor | null
): Prisma.EventWhereInput | undefined {
  if (!cursor || cursor.values.length < 1) return undefined;
  const startDate = new Date(cursor.values[0]!);
  if (Number.isNaN(startDate.getTime())) return undefined;
  return {
    OR: [
      { startDate: { lt: startDate } },
      { AND: [{ startDate }, { id: { lt: cursor.id } }] },
    ],
  };
}

export type AttendeeOrgCursorValues = {
  displayOrder: number;
  createdAt: Date;
  id: string;
};

export function decodeAttendeeOrgCursor(
  token: string | null | undefined
): AttendeeOrgCursorValues | null {
  const decoded = decodePreviewCursor(token);
  if (!decoded || decoded.values.length < 2) return null;
  const displayOrder = Number(decoded.values[0]);
  const createdAt = new Date(decoded.values[1]!);
  if (!Number.isFinite(displayOrder) || Number.isNaN(createdAt.getTime())) {
    return null;
  }
  return { displayOrder, createdAt, id: decoded.id };
}

export function encodeAttendeeOrgCursor(row: AttendeeOrgCursorValues): string {
  return encodePreviewCursor({
    values: [String(row.displayOrder), row.createdAt.toISOString()],
    id: row.id,
  });
}

export function attendeeOrgIsAfterCursor(
  row: AttendeeOrgCursorValues,
  cursor: AttendeeOrgCursorValues
): boolean {
  if (row.displayOrder !== cursor.displayOrder) {
    return row.displayOrder > cursor.displayOrder;
  }
  const rowTime = row.createdAt.getTime();
  const cursorTime = cursor.createdAt.getTime();
  if (rowTime !== cursorTime) return rowTime > cursorTime;
  return row.id > cursor.id;
}

export function attendeeOrganizationsKeysetWhere(
  cursor: AttendeeOrgCursorValues | null
): Prisma.EventAttendeeOrganizationWhereInput | undefined {
  if (!cursor) return undefined;
  return {
    OR: [
      { displayOrder: { gt: cursor.displayOrder } },
      {
        AND: [
          { displayOrder: cursor.displayOrder },
          { createdAt: { gt: cursor.createdAt } },
        ],
      },
      {
        AND: [
          { displayOrder: cursor.displayOrder },
          { createdAt: cursor.createdAt },
          { id: { gt: cursor.id } },
        ],
      },
    ],
  };
}

const upcomingEventInclude = {
  venue: true,
  _count: {
    select: { registrations: true, sessions: true, tracks: true },
  },
} satisfies Prisma.EventInclude;

const pastEventInclude = {
  venue: true,
  _count: { select: { sessions: true, registrations: true } },
} satisfies Prisma.EventInclude;

export type UpcomingEventRow = Prisma.EventGetPayload<{
  include: typeof upcomingEventInclude;
}>;

export type PastEventRow = Prisma.EventGetPayload<{
  include: typeof pastEventInclude;
}>;

export async function loadUpcomingEventsPage(options?: {
  cursor?: string | null;
  now?: Date;
}): Promise<PreviewPage<UpcomingEventRow>> {
  const pageSize = PUBLIC_PREVIEW_BUDGETS.upcomingEvents.shown;
  const decoded = decodePreviewCursor(options?.cursor);
  const keyset = upcomingEventsKeysetWhere(decoded);
  const now = options?.now ?? new Date();
  const fetched = await prisma.event.findMany({
    where: keyset
      ? { AND: [upcomingEventsWhere(now), keyset] }
      : upcomingEventsWhere(now),
    include: upcomingEventInclude,
    orderBy: upcomingEventsOrderBy(),
    take: PUBLIC_PREVIEW_BUDGETS.upcomingEvents.fetched,
  });
  return slicePreviewPage(fetched, pageSize, (last) =>
    encodePreviewCursor({
      values: [last.startDate.toISOString()],
      id: last.id,
    })
  );
}

export async function loadPastEventsPage(options?: {
  cursor?: string | null;
}): Promise<PreviewPage<PastEventRow>> {
  const pageSize = PUBLIC_PREVIEW_BUDGETS.pastEvents.shown;
  const decoded = decodePreviewCursor(options?.cursor);
  const keyset = pastEventsKeysetWhere(decoded);
  const fetched = await prisma.event.findMany({
    where: keyset
      ? { AND: [pastEventsWhere(), keyset] }
      : pastEventsWhere(),
    include: pastEventInclude,
    orderBy: pastEventsOrderBy(),
    take: PUBLIC_PREVIEW_BUDGETS.pastEvents.fetched,
  });
  return slicePreviewPage(fetched, pageSize, (last) =>
    encodePreviewCursor({
      values: [last.startDate.toISOString()],
      id: last.id,
    })
  );
}

export type SitewideSponsorRow = {
  id: string;
  companyName: string;
  logoUrl: string | null;
  website?: string | null;
  latestEventDate?: Date | null;
};

export async function loadSitewideSponsorsPreview(): Promise<{
  items: SitewideSponsorRow[];
  truncated: boolean;
}> {
  const fetched = await prisma.sponsor.findMany({
    where: { events: { some: { event: { AND: [publicEventListingWhere(), { status: { in: ['PUBLISHED', 'COMPLETED'] } }] } } } },
    select: {
      id: true, companyName: true, logoUrl: true, website: true,
      events: {
        where: {
          event: { AND: [publicEventListingWhere(), { status: { in: ['PUBLISHED', 'COMPLETED'] } }] },
        },
        orderBy: [{ event: { startDate: 'desc' } }, { id: 'asc' }],
        take: 1,
        select: { event: { select: { startDate: true } } },
      },
    },
    orderBy: sitewideSponsorsOrderBy(),
    take: PUBLIC_PREVIEW_BUDGETS.sitewideSponsors.fetched,
  });
  const organizations = deduplicateParticipatingOrganizations(fetched.map(({ events, ...sponsor }) => ({
    ...sponsor,
    latestEventDate: events[0]?.event.startDate ?? null,
  }))).filter(hasOrganizationLogo);
  const page = slicePreviewPage(
    organizations,
    PUBLIC_PREVIEW_BUDGETS.sitewideSponsors.shown,
    (last) =>
      encodePreviewCursor({
        values: [last.companyName],
        id: last.id,
      })
  );
  return {
    items: page.items,
    truncated: page.truncated || fetched.length === PUBLIC_PREVIEW_BUDGETS.sitewideSponsors.fetched,
  };
}

export type PastSpeakerSessionRow = {
  id: string;
  title?: string | null;
  speakerName: string | null;
  speakerTitle: string | null;
  speakerCompany: string | null;
  speakerBlurb: string | null;
  speakerPhoto: string | null;
  /**
   * When a speaker has one unambiguous linked account, its UserProfile takes precedence over the
   * stored snapshot.
   */
  speakerClerkUserId?: string | null;
  event: { slug: string; scheduleStatus?: 'DRAFT' | 'PUBLISHED' | null } | null;
};

const pastSpeakerSelect = {
  id: true,
  /** Session title — the talk a homepage speaker tile links to. */
  title: true,
  speakerName: true,
  speakerTitle: true,
  speakerCompany: true,
  speakerBlurb: true,
  speakerPhoto: true,
  speakerClerkUserId: true,
  /** scheduleStatus gates the talk title/link a homepage tile exposes. */
  event: { select: { slug: true, scheduleStatus: true } },
} satisfies Prisma.SessionSelect;

function pastSpeakerSessionsWhere(
  speakerName: Prisma.SessionWhereInput['speakerName']
): Prisma.SessionWhereInput {
  return {
    isPublished: true,
    speakerName,
    speakerPhoto: { not: null },
    event: { AND: [publicEventListingWhere(), { status: 'COMPLETED' }] },
  };
}

function slicePastSpeakerPage(
  fetched: PastSpeakerSessionRow[]
): PastSpeakerSessionRow[] {
  return slicePreviewPage(
    fetched,
    PUBLIC_PREVIEW_BUDGETS.pastSpeakers.shown,
    (last) =>
      encodePreviewCursor({
        values: [last.speakerName ?? ''],
        id: last.id,
      })
  ).items;
}

type LinkedAccountsByName = ReadonlyMap<string, readonly string[]>;

/**
 * Load every linked account for the normalized names represented by homepage speaker tiles. The
 * preview query can return only one spelling of a name, so use all published sessions in completed
 * events to detect same-name account ambiguity.
 */
async function loadLinkedAccountsByName(
  rows: readonly PastSpeakerSessionRow[]
): Promise<LinkedAccountsByName> {
  const wanted = new Set(
    rows
      .filter((row) => row.speakerClerkUserId)
      .map((row) => strictSpeakerNameKey(row.speakerName))
      .filter(Boolean)
  );
  if (wanted.size === 0) return new Map();
  const pairs = await prisma.session.findMany({
    where: {
      isPublished: true,
      speakerClerkUserId: { not: null },
      event: { AND: [publicEventListingWhere(), { status: 'COMPLETED' }] },
    },
    select: { speakerName: true, speakerClerkUserId: true },
    distinct: ['speakerName', 'speakerClerkUserId'],
  });
  const accounts = new Map<string, string[]>();
  for (const pair of pairs) {
    if (!pair.speakerClerkUserId) continue;
    const key = strictSpeakerNameKey(pair.speakerName);
    if (!wanted.has(key)) continue;
    accounts.set(key, [...(accounts.get(key) ?? []), pair.speakerClerkUserId]);
  }
  return accounts;
}

/**
 * Apply UserProfile fields only when a normalized speaker name maps to one linked account across
 * the database scope. Preserve snapshots when two accounts share that name.
 */
async function withLinkedSpeakerProfiles<T extends PastSpeakerSessionRow>(
  rows: T[],
  loaded?: { profiles: LinkedSpeakerProfiles; accountsByName: LinkedAccountsByName }
): Promise<T[]> {
  const profiles =
    loaded?.profiles ??
    (await loadLinkedSpeakerProfiles(rows.map((row) => row.speakerClerkUserId)));
  if (profiles.size === 0) return rows;
  const accountsByName =
    loaded?.accountsByName ?? (await loadLinkedAccountsByName(rows));
  return rows.map((row) => {
    const account = soleLinkedAccount(
      accountsByName.get(strictSpeakerNameKey(row.speakerName)) ?? []
    );
    const profile =
      account && account === row.speakerClerkUserId
        ? linkedSpeakerProfile(profiles, account)
        : null;
    if (!profile) return row;
    const display = resolveSpeakerDisplay(
      speakerSnapshot({
        photo: row.speakerPhoto,
        company: row.speakerCompany,
        jobTitle: row.speakerTitle,
      }),
      profile
    );
    return {
      ...row,
      speakerPhoto: display.photo,
      speakerCompany: display.company,
      speakerTitle: display.jobTitle,
    };
  });
}

/**
 * Upper bound on curated names the past-speaker query will look up. Mirrors
 * MAX_FEATURED_SPEAKER_NAMES in organization-homepage-write.ts (not imported:
 * that module pulls in `server-only` write helpers); legacy rows written
 * before that validator are clamped here so the `in` list stays bounded.
 */
const MAX_CURATED_PAST_SPEAKER_NAMES = 50;

/**
 * Curated names first, in the organizer's order, then alphabetical fill.
 *
 * The curated query fetches every curated row (at most one per name, via
 * `distinct`) and orders by curated-list index BEFORE the `shown` budget is
 * applied. Ordering that query by `speakerName asc` with `take: 13` would
 * let alphabetical order decide which curated speakers survive the cut, and
 * the homepage `byName` lookup would silently omit a featured speaker who
 * sorts late. The curated page carries no cursor: the homepage grid is a
 * fixed teaser and nothing pages past it.
 */
export async function loadPastSpeakerSessionsPreview(
  curatedNames: readonly string[] = []
): Promise<PastSpeakerSessionRow[]> {
  const budget = PUBLIC_PREVIEW_BUDGETS.pastSpeakers.fetched;
  const shown = PUBLIC_PREVIEW_BUDGETS.pastSpeakers.shown;
  const names = [
    ...new Set(curatedNames.filter((name) => name.trim().length > 0)),
  ].slice(0, MAX_CURATED_PAST_SPEAKER_NAMES);
  const orderBy = [
    { speakerName: 'asc' as const },
    { id: 'asc' as const },
  ];

  if (names.length === 0) {
    const fetched = await prisma.session.findMany({
      where: pastSpeakerSessionsWhere({ not: null }),
      select: pastSpeakerSelect,
      distinct: ['speakerName'],
      orderBy,
      take: budget,
    });
    return withLinkedSpeakerProfiles(slicePastSpeakerPage(fetched));
  }

  const curatedRows = await prisma.session.findMany({
    where: pastSpeakerSessionsWhere({ in: names }),
    select: pastSpeakerSelect,
    distinct: ['speakerName'],
    orderBy,
    take: names.length,
  });
  const rank = new Map(names.map((name, index) => [name, index]));
  const curated = curatedRows
    .filter((row) => row.speakerName !== null && rank.has(row.speakerName))
    .sort(
      (a, b) =>
        (rank.get(a.speakerName as string) ?? 0) -
        (rank.get(b.speakerName as string) ?? 0)
    );
  if (curated.length >= shown) {
    return withLinkedSpeakerProfiles(curated.slice(0, shown));
  }

  const fetchedNames = curated
    .map((row) => row.speakerName)
    .filter((name): name is string => Boolean(name));
  const others = await prisma.session.findMany({
    where: pastSpeakerSessionsWhere({
      not: null,
      notIn: fetchedNames,
    }),
    select: pastSpeakerSelect,
    distinct: ['speakerName'],
    orderBy,
    take: budget - curated.length,
  });
  return withLinkedSpeakerProfiles(slicePastSpeakerPage([...curated, ...others]));
}

const featuredSessionInclude = {
  track: true,
  room: true,
  virtualSession: { select: { id: true } },
} satisfies Prisma.SessionInclude;

export type FeaturedSessionRow = Prisma.SessionGetPayload<{
  include: typeof featuredSessionInclude;
}>;

export async function loadEventFeaturedSessions(input: {
  eventId: string;
  startDate: Date;
  endDate: Date;
  scheduleStatus: ScheduleVisibilityState;
}): Promise<FeaturedSessionRow[]> {
  if (!isSchedulePublished(input.scheduleStatus)) return [];
  return prisma.session.findMany({
    where: {
      eventId: input.eventId,
      isPublished: true,
      startTime: { gte: input.startDate },
      endTime: {
        gt: prisma.session.fields.startTime,
        lte: input.endDate
      },
    },
    include: featuredSessionInclude,
    orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
    take: PUBLIC_PREVIEW_BUDGETS.featuredSessions.fetched,
  });
}

/** O(1) published-session total — not a row fetch. */
export async function countEventPublishedSessions(
  eventId: string
): Promise<number> {
  return prisma.session.count({
    where: { eventId, isPublished: true },
  });
}

export type FeaturedSpeakerRow = {
  name: string;
  photo: string | null;
  title: string | null;
  company: string | null;
};

/** The database resolves ownership and distinct identities before returning at most eight people. */
export const PUBLIC_SPEAKER_SOURCE_LIMIT = 8;
const speakerWhitespace = ' \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
export async function loadEventFeaturedSpeakers(input: { eventId: string; startDate: Date; endDate: Date; scheduleStatus: ScheduleVisibilityState }): Promise<FeaturedSpeakerRow[]> {
  const budget = PUBLIC_PREVIEW_BUDGETS.featuredSpeakers;
  if (!isSchedulePublished(input.scheduleStatus) || budget.fetched < budget.shown) return [];
  const rules = speakerSqlCaseRules(); const key = (name: Prisma.Sql) => Prisma.sql`regexp_replace(translate(replace(regexp_replace(btrim(coalesce(${name}, ''), r.ws), r.sigma, '\\1ς', 'g'), 'İ', 'i̇'), r.upper, r.lower), r.spaces, ' ', 'g')`;
  const rows = await prisma.$queryRaw<FeaturedSpeakerRow[]>(Prisma.sql`
WITH rules AS (SELECT ${speakerWhitespace}::text ws, ${`[${speakerWhitespace}]+`}::text spaces,
 ${rules.upper}::text upper, ${rules.lower}::text lower, ${rules.sigma}::text sigma),
source AS (
 SELECT s.id, s."sessionType", s."speakerName", s."startTime", p."displayOrder", p.id pid,
 coalesce(nullif(btrim(p.name, r.ws), ''), btrim(s."speakerName", r.ws)) name,
 ${key(Prisma.sql`coalesce(p.name, s."speakerName")`)} person_key, ${key(Prisma.sql`s."speakerName"`)} flat_key,
 nullif(btrim(p."imageUrl", r.ws), '') photo, nullif(btrim(p.title, r.ws), '') title, nullif(btrim(p.company, r.ws), '') company,
 nullif(btrim(s."speakerPhoto", r.ws), '') flat_photo, nullif(btrim(s."speakerTitle", r.ws), '') flat_title,
 nullif(btrim(s."speakerCompany", r.ws), '') flat_company, nullif(btrim(c."jobTitle", r.ws), '') cfp_title, nullif(btrim(c.organization, r.ws), '') cfp_company
 FROM "Session" s CROSS JOIN rules r
 LEFT JOIN "SessionSpeaker" p ON p."sessionId" = s.id AND btrim(p.name, r.ws) <> ''
 LEFT JOIN "CfpSubmission" c ON c."sessionId" = s.id AND c."eventId" = s."eventId"
 WHERE s."eventId" = ${input.eventId} AND s."isPublished" = true
 AND (btrim(coalesce(s."speakerName", ''), r.ws) <> '' OR p.id IS NOT NULL)
 AND s."sessionType"::text NOT IN (${Prisma.join([...PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES])})
 AND s."startTime" >= ${input.startDate} AND s."endTime" <= ${input.endDate} AND s."endTime" > s."startTime"
), owned AS (
 SELECT source.*, person_key = flat_key OR NOT bool_or(person_key = flat_key) OVER (PARTITION BY id) inherits FROM source
), people AS (
 SELECT DISTINCT ON (person_key) name,
 coalesce(photo, CASE WHEN inherits THEN flat_photo END) photo,
 coalesce(title, CASE WHEN inherits THEN flat_title END, CASE WHEN person_key = flat_key THEN cfp_title END) title,
 coalesce(company, CASE WHEN inherits THEN flat_company END, CASE WHEN person_key = flat_key THEN cfp_company END) company,
 "sessionType", "speakerName", "startTime", id, "displayOrder", pid
 FROM owned ORDER BY person_key, "sessionType", "speakerName", "startTime", id, "displayOrder", pid
)
SELECT name, photo, title, company FROM people ORDER BY "sessionType", "speakerName", "startTime", id, "displayOrder", pid
LIMIT ${Math.min(PUBLIC_SPEAKER_SOURCE_LIMIT, budget.fetched)}
`);
  // Defensive normalization for adapters; SQL already returns the bounded distinct roster.
  const people = new Map<string, FeaturedSpeakerRow>();
  for (const row of rows) { const key = strictSpeakerNameKey(row.name); if (key && !people.has(key)) people.set(key, { ...row, name: row.name.trim() }); }
  return [...people.values()].slice(0, budget.shown);
}
export async function loadEventFeaturedKeynotes(input: {
  eventId: string;
  scheduleStatus: ScheduleVisibilityState;
}): Promise<FeaturedSessionRow[]> {
  if (!isSchedulePublished(input.scheduleStatus)) return [];
  return prisma.session.findMany({
    where: {
      eventId: input.eventId,
      isPublished: true,
      isFeatured: true,
    },
    include: featuredSessionInclude,
    orderBy: [
      { featuredOrder: { sort: 'asc', nulls: 'last' } },
      { startTime: 'asc' },
      { id: 'asc' },
    ],
    take: PUBLIC_PREVIEW_BUDGETS.featuredKeynotes.fetched,
  });
}

const eventSponsorInclude = {
  sponsor: true,
  tier: true,
} satisfies Prisma.EventSponsorInclude;

export type EventSponsorPreviewRow = Prisma.EventSponsorGetPayload<{
  include: typeof eventSponsorInclude;
}>;

function publicEventSponsorPreviewWhere(
  extra: Prisma.EventSponsorWhereInput
): Prisma.EventSponsorWhereInput {
  return {
    AND: [publicEventSponsorWhere(), extra],
  };
}

function paidEventSponsorWhere(
  eventId: string,
  kind: Prisma.SponsorTierWhereInput['kind']
): Prisma.EventSponsorWhereInput {
  return publicEventSponsorPreviewWhere({
    eventId,
    NOT: { tier: communityPartnerTierWhere() },
    tier: { kind },
  });
}

/**
 * Fetch organizing sponsors first because Prisma cannot CASE-order SponsorTierKind, then fill the
 * remaining preview budget from other tiers. Run both reads in one RepeatableRead transaction so
 * concurrent tier changes cannot duplicate or omit a sponsor; Serializable adds retryable
 * write-conflict risk without benefiting these read-only queries.
 */
export async function loadEventPaidSponsors(
  eventId: string
): Promise<EventSponsorPreviewRow[]> {
  const budget = PUBLIC_PREVIEW_BUDGETS.paidSponsors.fetched;
  return prisma.$transaction(
    async (tx) => {
      const organizing = await tx.eventSponsor.findMany({
        where: paidEventSponsorWhere(eventId, 'ORGANIZING'),
        include: eventSponsorInclude,
        orderBy: paidSponsorsOrderBy(),
        take: budget,
      });
      if (organizing.length >= budget) return organizing;

      const remaining = budget - organizing.length;
      const others = await tx.eventSponsor.findMany({
        where: paidEventSponsorWhere(eventId, { not: 'ORGANIZING' }),
        include: eventSponsorInclude,
        orderBy: paidSponsorsOrderBy(),
        take: remaining,
      });
      return [...organizing, ...others];
    },
    { isolationLevel: 'RepeatableRead' }
  );
}

export async function loadEventCommunityPartners(
  eventId: string
): Promise<EventSponsorPreviewRow[]> {
  return prisma.eventSponsor.findMany({
    where: publicEventSponsorPreviewWhere({
      eventId,
      tier: communityPartnerTierWhere(),
    }),
    include: eventSponsorInclude,
    orderBy: [{ sponsor: { companyName: 'asc' } }, { id: 'asc' }],
    take: PUBLIC_PREVIEW_BUDGETS.communityPartners.fetched,
  });
}

export type AttendeeOrganizationPreviewRow = {
  id: string;
  name: string;
  logoUrl: string | null;
  displayOrder: number;
  createdAt: Date;
};

export async function loadEventAttendeeOrganizationsPage(options: {
  eventId: string;
  cursor?: string | null;
}): Promise<PreviewPage<AttendeeOrganizationPreviewRow>> {
  const pageSize = PUBLIC_PREVIEW_BUDGETS.attendeeOrganizations.shown;
  const cursor = decodeAttendeeOrgCursor(options.cursor);
  const keyset = attendeeOrganizationsKeysetWhere(cursor);
  const fetched = await prisma.eventAttendeeOrganization.findMany({
    where: keyset
      ? { AND: [{ eventId: options.eventId }, keyset] }
      : { eventId: options.eventId },
    orderBy: attendeeOrganizationsOrderBy(),
    take: PUBLIC_PREVIEW_BUDGETS.attendeeOrganizations.fetched,
    select: {
      id: true,
      name: true,
      logoUrl: true,
      displayOrder: true,
      createdAt: true,
    },
  });
  return slicePreviewPage(fetched, pageSize, encodeAttendeeOrgCursor);
}

/**
 * In-memory keyset walk used by the 10,000-row cursor test. Mirrors the
 * Prisma `take + 1` / value-cursor contract so a deleted cursor row does
 * not restart from page 1.
 */
export function paginateAttendeeOrgsInMemory(
  rows: AttendeeOrgCursorValues[],
  pageSize: number,
  cursorToken: string | null
): PreviewPage<AttendeeOrgCursorValues> {
  const cursor = decodeAttendeeOrgCursor(cursorToken);
  const sorted = [...rows].sort((a, b) => {
    if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
    const time = a.createdAt.getTime() - b.createdAt.getTime();
    if (time !== 0) return time;
    return a.id.localeCompare(b.id);
  });
  const after = cursor
    ? sorted.filter((row) => attendeeOrgIsAfterCursor(row, cursor))
    : sorted;
  return slicePreviewPage(
    after.slice(0, pageSize + 1),
    pageSize,
    encodeAttendeeOrgCursor
  );
}

/** Completed events the speaker wall reads before grouping them by year. */
const SPEAKER_WALL_EVENT_BUDGET = 12;
/** Curated names the wall looks up per year, so the `in` list stays bounded. */
const SPEAKER_WALL_CURATED_NAME_BUDGET = 50;

export type SpeakerWallYearRows = {
  year: number;
  rows: PastSpeakerSessionRow[];
};

/**
 * Load bounded past-speaker rows by completed-event year for the homepage wall. Return all curated
 * matches before the per-year cut so organizer ranking takes precedence over the alphabetical fill.
 */
export async function loadSpeakerWallSessions(
  curatedNames: readonly string[],
  perYear: number
): Promise<SpeakerWallYearRows[]> {
  const limit = Math.min(
    Math.max(Math.trunc(perYear) || 1, 1),
    MAX_SPEAKER_WALL_LIMIT
  );
  const names = [
    ...new Set(curatedNames.filter((name) => name.trim().length > 0)),
  ].slice(0, SPEAKER_WALL_CURATED_NAME_BUDGET);
  const events = await prisma.event.findMany({
    where: { AND: [publicEventListingWhere(), { status: 'COMPLETED' }] },
    select: { id: true, startDate: true },
    orderBy: [{ startDate: 'desc' }, { id: 'asc' }],
    take: SPEAKER_WALL_EVENT_BUDGET,
  });

  const eventIdsByYear = new Map<number, string[]>();
  for (const event of events) {
    const year = event.startDate.getUTCFullYear();
    eventIdsByYear.set(year, [...(eventIdsByYear.get(year) ?? []), event.id]);
  }
  const years = [...eventIdsByYear]
    .sort(([a], [b]) => b - a)
    .slice(0, MAX_SPEAKER_WALL_YEARS);
  const orderBy = [{ speakerName: 'asc' as const }, { id: 'asc' as const }];

  const byYear = await Promise.all(
    years.map(async ([year, eventIds]) => {
      const where = (
        speakerName: Prisma.SessionWhereInput['speakerName']
      ): Prisma.SessionWhereInput => ({
        ...pastSpeakerSessionsWhere(speakerName),
        eventId: { in: eventIds },
      });
      const curated =
        names.length === 0
          ? []
          : await prisma.session.findMany({
              where: where({ in: names }),
              select: pastSpeakerSelect,
              distinct: ['speakerName'],
              orderBy,
              take: names.length,
            });
      if (curated.length >= limit) return { year, rows: curated };

      const fill = await prisma.session.findMany({
        where: where(
          names.length === 0 ? { not: null } : { not: null, notIn: names }
        ),
        select: pastSpeakerSelect,
        distinct: ['speakerName'],
        orderBy,
        take: limit - curated.length,
      });
      return { year, rows: [...curated, ...fill] };
    })
  );
  // One profile query and one account-conflict query for every year's rows.
  // The wall's "all" view dedupes names across years, and the conflict query
  // reads every completed event, so names group across every year too.
  const allRows = byYear.flatMap(({ rows }) => rows);
  const profiles = await loadLinkedSpeakerProfiles(
    allRows.map((row) => row.speakerClerkUserId)
  );
  const accountsByName =
    profiles.size === 0 ? new Map() : await loadLinkedAccountsByName(allRows);
  return Promise.all(
    byYear.map(async ({ year, rows }) => ({
      year,
      rows: await withLinkedSpeakerProfiles(rows, { profiles, accountsByName }),
    }))
  );
}
