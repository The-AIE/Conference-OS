/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Temporary rollout-safe EventSponsor reads.
 *
 * Production may still lack later profile columns (`publicSlug`, `profileDraft`,
 * `profileStatus`, `profileVersion`) and other post-release EventSponsor fields.
 * Prisma `include` selects every scalar, so a missing column becomes HTTP 500.
 * Probe `information_schema`, cache a successful result, fall back to the legacy id/slug route, and
 * omit draft/status features until the migration is applied. Remove this
 * module after those columns exist in every served database.
 */

import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { isPublicEventSponsor } from '@/lib/public-sponsors';
import { looksLikeCuid } from '@/lib/sponsor-public-path';
import { slugify } from '@/lib/slug';

const log = createLogger('event-sponsor-rollout-read');

/** Profile columns named by the production rollout. Absent until migrated. */
export const EVENT_SPONSOR_PROFILE_COLUMNS = [
  'publicSlug',
  'profileDraft',
  'profileStatus',
  'profileVersion',
] as const;

export type EventSponsorProfileColumn =
  (typeof EVENT_SPONSOR_PROFILE_COLUMNS)[number];

const PUBLIC_EVENT_SELECT = {
  name: true,
  slug: true,
  seedBatch: true,
  demoMode: true,
  status: true,
  endDate: true,
  externalTicketUrl: true,
} as const;

const PUBLIC_SPONSOR_SELECT = {
  companyName: true,
  website: true,
  logoUrl: true,
  description: true,
  linkedinUrl: true,
  xHandle: true,
} as const;

const PUBLIC_TIER_SELECT = {
  name: true,
  kind: true,
  price: true,
} as const;

const PUBLIC_VIRTUAL_BOOTH_SELECT = {
  include: {
    offers: { orderBy: { displayOrder: 'asc' as const } },
    assets: { orderBy: { displayOrder: 'asc' as const } },
  },
} as const;

/**
 * Explicit public detail fields. Omits invoice and affiliate columns that
 * older databases may lack, and never asks Prisma for undeclared profile
 * columns.
 */
export const PUBLIC_EVENT_SPONSOR_DETAIL_SELECT = {
  id: true,
  eventId: true,
  paid: true,
  pipelineStage: true,
  logoUrl: true,
  boothNumber: true,
  customBenefits: true,
  publishCodeOnPartnerPage: true,
  ctaTitle: true,
  ctaDescription: true,
  ctaUrl: true,
  ctaLabel: true,
  event: { select: PUBLIC_EVENT_SELECT },
  sponsor: { select: PUBLIC_SPONSOR_SELECT },
  tier: { select: PUBLIC_TIER_SELECT },
  virtualBooth: PUBLIC_VIRTUAL_BOOTH_SELECT,
} as const satisfies Prisma.EventSponsorSelect;

/** Same public detail shape without `publishCodeOnPartnerPage`. */
export const LEGACY_PUBLIC_EVENT_SPONSOR_DETAIL_SELECT = {
  id: true,
  eventId: true,
  paid: true,
  pipelineStage: true,
  logoUrl: true,
  boothNumber: true,
  customBenefits: true,
  ctaTitle: true,
  ctaDescription: true,
  ctaUrl: true,
  ctaLabel: true,
  event: { select: PUBLIC_EVENT_SELECT },
  sponsor: { select: PUBLIC_SPONSOR_SELECT },
  tier: { select: PUBLIC_TIER_SELECT },
  virtualBooth: PUBLIC_VIRTUAL_BOOTH_SELECT,
} as const satisfies Prisma.EventSponsorSelect;

export type PublicEventSponsorDetail = Prisma.EventSponsorGetPayload<{
  select: typeof PUBLIC_EVENT_SPONSOR_DETAIL_SELECT;
}>;

type LegacyPublicEventSponsorDetail = Prisma.EventSponsorGetPayload<{
  select: typeof LEGACY_PUBLIC_EVENT_SPONSOR_DETAIL_SELECT;
}>;

/** Successful probe results stay cached. Failed probes retry after this delay. */
export const EVENT_SPONSOR_PROFILE_PROBE_RETRY_MS = 5_000;

let profileColumnsCache: boolean | null = null;
let profileColumnsProbe: Promise<boolean> | null = null;
let profileColumnsProbeFailedAt = 0;

export function resetEventSponsorProfileColumnCache(): void {
  profileColumnsCache = null;
  profileColumnsProbe = null;
  profileColumnsProbeFailedAt = 0;
}

function databaseErrorCodes(error: unknown): string[] {
  if (!error || typeof error !== 'object') return [];
  const record = error as {
    code?: unknown;
    meta?: { code?: unknown };
    cause?: { originalCode?: unknown; code?: unknown };
  };
  return [record.code, record.meta?.code, record.cause?.originalCode, record.cause?.code]
    .filter((code) => code != null && code !== '')
    .map((code) => String(code));
}

function databaseErrorCode(error: unknown): string {
  return databaseErrorCodes(error)[0] ?? '';
}

/** Prisma P2022, PostgreSQL 42703, or a nested driver missing-column code. */
export function isMissingColumnError(error: unknown): boolean {
  return databaseErrorCodes(error).some(
    (code) => code === 'P2022' || code === '42703',
  );
}

/** Prisma P2021, PostgreSQL 42P01, or a nested driver missing-table code. */
export function isMissingTableError(error: unknown): boolean {
  return databaseErrorCodes(error).some(
    (code) => code === 'P2021' || code === '42P01',
  );
}

export function isSchemaDriftError(error: unknown): boolean {
  return isMissingColumnError(error) || isMissingTableError(error);
}

async function probeProfileColumns(): Promise<boolean | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'EventSponsor'
        AND column_name IN (
          'publicSlug',
          'profileDraft',
          'profileStatus',
          'profileVersion'
        )
    `;
    const found = new Set(rows.map((row) => row.column_name));
    return EVENT_SPONSOR_PROFILE_COLUMNS.every((column) => found.has(column));
  } catch (error) {
    log.warn('EventSponsor profile column probe failed; using legacy reads', {
      code: databaseErrorCode(error) || 'unknown',
    });
    return null;
  }
}

/**
 * True only when every named profile column is present. Successful results
 * are cached for the process. A failed probe uses legacy reads for this
 * request and retries after a short backoff instead of looking like missing
 * columns for the rest of the process lifetime.
 */
export function eventSponsorProfileColumnsReady(): Promise<boolean> {
  if (profileColumnsCache !== null) {
    return Promise.resolve(profileColumnsCache);
  }
  if (profileColumnsProbe) return profileColumnsProbe;
  if (
    profileColumnsProbeFailedAt > 0 &&
    Date.now() - profileColumnsProbeFailedAt < EVENT_SPONSOR_PROFILE_PROBE_RETRY_MS
  ) {
    return Promise.resolve(false);
  }
  profileColumnsProbe = probeProfileColumns()
    .then((ready) => {
      if (ready === null) {
        profileColumnsProbeFailedAt = Date.now();
        return false;
      }
      profileColumnsCache = ready;
      profileColumnsProbeFailedAt = 0;
      return ready;
    })
    .finally(() => {
      profileColumnsProbe = null;
    });
  return profileColumnsProbe;
}

function withLegacyPublishFlag(
  row: LegacyPublicEventSponsorDetail,
): PublicEventSponsorDetail {
  return { ...row, publishCodeOnPartnerPage: false };
}

async function findDetailById(
  id: string,
): Promise<PublicEventSponsorDetail | null> {
  try {
    return await prisma.eventSponsor.findUnique({
      where: { id },
      select: PUBLIC_EVENT_SPONSOR_DETAIL_SELECT,
    });
  } catch (error) {
    if (!isMissingColumnError(error)) throw error;
    log.warn('EventSponsor detail read missed a column; retrying legacy select', {
      code: databaseErrorCode(error),
    });
    const row = await prisma.eventSponsor.findUnique({
      where: { id },
      select: LEGACY_PUBLIC_EVENT_SPONSOR_DETAIL_SELECT,
    });
    return row ? withLegacyPublishFlag(row) : null;
  }
}

async function findDetailsForEvent(
  eventId: string,
): Promise<PublicEventSponsorDetail[]> {
  try {
    return await prisma.eventSponsor.findMany({
      where: { eventId },
      select: PUBLIC_EVENT_SPONSOR_DETAIL_SELECT,
    });
  } catch (error) {
    if (!isMissingColumnError(error)) throw error;
    log.warn('EventSponsor list read missed a column; retrying legacy select', {
      code: databaseErrorCode(error),
    });
    const rows = await prisma.eventSponsor.findMany({
      where: { eventId },
      select: LEGACY_PUBLIC_EVENT_SPONSOR_DETAIL_SELECT,
    });
    return rows.map(withLegacyPublishFlag);
  }
}

async function findIdByPublicSlug(
  eventId: string,
  segment: string,
): Promise<string | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM "EventSponsor"
      WHERE "eventId" = ${eventId}
        AND "publicSlug" = ${segment}
      LIMIT 2
    `;
    return rows.length === 1 ? rows[0]!.id : null;
  } catch (error) {
    if (isSchemaDriftError(error)) {
      log.warn('EventSponsor publicSlug lookup unavailable; using legacy route', {
        code: databaseErrorCode(error),
      });
      return null;
    }
    throw error;
  }
}

function visibleOnEvent(
  row: PublicEventSponsorDetail | null,
  eventSlug: string,
): PublicEventSponsorDetail | null {
  if (!row) return null;
  if (row.event.slug !== eventSlug) return null;
  if (!isPublicEventSponsor(row)) return null;
  return row;
}

/**
 * Resolve a public sponsor or partner URL segment.
 *
 * When profile columns exist, a unique `publicSlug` wins. Otherwise, and on
 * any missing-column error, use the legacy CUID id and then a unique
 * company-name slug.
 */
export async function resolvePublicEventSponsor(
  eventSlug: string,
  segment: string,
): Promise<PublicEventSponsorDetail | null> {
  const profileReady = await eventSponsorProfileColumnsReady();

  if (profileReady) {
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true },
    });
    if (event) {
      const slugId = await findIdByPublicSlug(event.id, segment);
      if (slugId) {
        const bySlug = visibleOnEvent(await findDetailById(slugId), eventSlug);
        if (bySlug) return bySlug;
      }
    }
  }

  if (looksLikeCuid(segment)) {
    const byId = visibleOnEvent(await findDetailById(segment), eventSlug);
    if (byId) return byId;
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true },
  });
  if (!event) return null;

  const matches = (await findDetailsForEvent(event.id)).filter(
    (row) =>
      slugify(row.sponsor.companyName) === segment && isPublicEventSponsor(row),
  );
  return matches.length === 1 ? matches[0]! : null;
}

/**
 * Retry a sponsor-route read after P2022 by dropping optional later columns.
 * Callers supply the reduced query; this helper only classifies the error.
 */
export async function readEventSponsorOrLegacy<T>(
  primary: () => Promise<T>,
  legacy: () => Promise<T>,
): Promise<T> {
  try {
    return await primary();
  } catch (error) {
    if (!isMissingColumnError(error)) throw error;
    log.warn('EventSponsor route read missed a column; using legacy select', {
      code: databaseErrorCode(error),
    });
    return legacy();
  }
}
