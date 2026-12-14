/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Share EventPageConfig and travel validation plus guarded transactions between organizer actions
 * and MCP tools. Callers retain responsibility for authorization and revalidation; this module has
 * no Next.js request dependencies.
 */
import { prisma } from './db';
import type { Prisma } from '@prisma/client';
import { normalizeOptionalHttpUrl } from './url-validation';
import { normalizePublicCtaHref, readPublicCtaHref } from './external-ticket';
import {
  sanitizeTravelContent,
  type EventTravelContent,
} from './event-travel-content';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Report an optimistic-concurrency conflict when updatedAt advances after the client's read.
 * Guarded writes must not silently overwrite another request.
 */
export const EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE =
  'Public page sections were updated elsewhere. Reload and try again.';

/**
 * Reject stale travel read-merge-write operations so a PATCH cannot restore a field that another
 * writer just changed.
 */
export const EVENT_TRAVEL_CONTENT_CONFLICT_MESSAGE =
  'Travel content was updated elsewhere. Reload and try again.';

export type EventPageSectionDto = {
  sectionKey: string;
  position: number;
  isVisible: boolean;
};

export type OrderedSectionEntry = { key: string; visible: boolean };

export type EventPageConfigFieldData = {
  heroHeadline: string | null;
  heroSubhead: string | null;
  heroCtaLabel: string | null;
  heroCtaHref: string | null;
  aboutBody: string | null;
  logoUrl: string | null;
  heroImageUrl: string | null;
  heroVideoUrl: string | null;
  heroPosterUrl: string | null;
  accentColor: string | null;
};

export type EventSizzleFieldData = {
  sizzleVideoUrl?: string | null;
  sizzlePosterUrl?: string | null;
};

/** Raw (pre-validation) content fields accepted by both write entrypoints. */
export type EventPageConfigContentInput = {
  heroHeadline?: string | null;
  heroSubhead?: string | null;
  heroCtaLabel?: string | null;
  heroCtaHref?: string | null;
  aboutBody?: string | null;
  logoUrl?: string | null;
  heroImageUrl?: string | null;
  heroVideoUrl?: string | null;
  heroPosterUrl?: string | null;
  accentColor?: string | null;
  /**
   * Store per-event sizzle fields on Event. Omitted keys preserve existing values, while present
   * keys, including null, are written.
   */
  sizzleVideoUrl?: string | null;
  sizzlePosterUrl?: string | null;
};

export type EventPageConfigRecord = {
  id: string;
  eventId: string;
  sections: unknown;
  heroHeadline: string | null;
  heroSubhead: string | null;
  heroCtaLabel: string | null;
  heroCtaHref: string | null;
  aboutBody: string | null;
  logoUrl: string | null;
  heroImageUrl: string | null;
  heroVideoUrl: string | null;
  heroPosterUrl: string | null;
  accentColor: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export function parseExpectedUpdatedAt(value: string | null): Date | null {
  if (value == null) return null;
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('expectedUpdatedAt must be an ISO timestamp or null.');
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('expectedUpdatedAt must be an ISO timestamp or null.');
  }
  return parsed;
}

export function sameInstant(a: Date | null | undefined, b: Date | null): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return a.getTime() === b.getTime();
}

/**
 * Normalize an optional public media URL: empty → null; site-relative path
 * (`/events/…/sizzle.mp4`) kept as-is (seeded assets); absolute HTTPS
 * normalized via the shared SSRF-safe helper. Matches Organization sizzle
 * field rules so `/events/ai-space-jam/sizzle.mp4` is saveable.
 */
export function normalizeOptionalUrlOrSitePath(
  value: string | null | undefined,
  label: string,
  kind: 'link' | 'image' = 'link'
): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a web address or site path.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    if (trimmed.length > 2048) {
      throw new Error(
        `${label} must be 2,048 characters or fewer.`
      );
    }
    if (/[\s\p{Cc}]/u.test(trimmed)) {
      throw new Error(
        `${label} cannot contain whitespace or control characters.`
      );
    }
    // WHATWG URLs treat backslashes as path separators. A value such as
    // `/\\evil.example/video.mp4` resolves to an external host in browsers,
    // so it is not a safe site-relative asset path.
    if (trimmed.includes('\\')) {
      throw new Error(`${label} cannot contain backslashes.`);
    }
    return trimmed;
  }
  return normalizeOptionalHttpUrl(trimmed, { label, kind });
}

function emptyToNull(value: string | null | undefined): string | null {
  if (value == null) return null;
  const t = value.trim();
  return t.length > 0 ? t : null;
}

/**
 * Validate + normalize every EventPageConfig content field and the optional
 * Event sizzle fields. Throws on the first invalid value; never writes.
 */
export function normalizeEventPageConfigFields(
  data: EventPageConfigContentInput,
  existingHref?: string | null
): { configFields: EventPageConfigFieldData; eventFields: EventSizzleFieldData } {
  const accentColor = data.accentColor?.trim() || null;
  if (accentColor && !HEX_COLOR_RE.test(accentColor)) {
    throw new Error('Accent color must be a hex value like #ef8b39');
  }

  const requestedHref = data.heroCtaHref === undefined ? existingHref : data.heroCtaHref;
  const heroCtaHref = requestedHref?.trim() === existingHref?.trim() && readPublicCtaHref(existingHref)
    ? existingHref!.trim()
    : normalizePublicCtaHref(requestedHref);

  const logoUrl = normalizeOptionalHttpUrl(emptyToNull(data.logoUrl), {
    label: 'Public page logo URL',
    kind: 'image',
  });
  const heroImageUrl = normalizeOptionalHttpUrl(emptyToNull(data.heroImageUrl), {
    label: 'Hero image URL',
    kind: 'image',
  });
  // Allow site-relative hero video and poster paths such as /events/slug/hero.mp4 so seeded assets
  // remain saveable. Validate absolute URLs through the shared SSRF-safe normalizer.
  const heroVideoUrl = normalizeOptionalUrlOrSitePath(
    data.heroVideoUrl,
    'Hero background video URL',
    'image'
  );
  const heroPosterUrl = normalizeOptionalUrlOrSitePath(
    data.heroPosterUrl,
    'Hero background poster URL',
    'image'
  );

  // Update only sizzle fields explicitly supplied by the caller.
  const eventFields: EventSizzleFieldData = {};
  if (data.sizzleVideoUrl !== undefined) {
    eventFields.sizzleVideoUrl = normalizeOptionalUrlOrSitePath(
      data.sizzleVideoUrl,
      'Sizzle reel URL',
      'image'
    );
  }
  if (data.sizzlePosterUrl !== undefined) {
    eventFields.sizzlePosterUrl = normalizeOptionalUrlOrSitePath(
      data.sizzlePosterUrl,
      'Sizzle poster URL',
      'image'
    );
  }

  return {
    configFields: {
      heroHeadline: emptyToNull(data.heroHeadline),
      heroSubhead: emptyToNull(data.heroSubhead),
      heroCtaLabel: emptyToNull(data.heroCtaLabel),
      heroCtaHref,
      aboutBody: emptyToNull(data.aboutBody),
      logoUrl,
      heroImageUrl,
      heroVideoUrl,
      heroPosterUrl,
      accentColor,
    },
    eventFields,
  };
}

/**
 * Atomically dual-write canonical EventPageSection rows + legacy
 * EventPageConfig.sections JSON under an updatedAt optimistic-concurrency
 * guard. One transaction covers both stores so they cannot diverge; a stale
 * expectedUpdatedAt fails with EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE rather
 * than clobbering a newer reorder/visibility mutation.
 */
export async function writeEventPageSectionsAtomically(args: {
  eventId: string;
  orderedSections: OrderedSectionEntry[];
  expectedUpdatedAt: Date | null;
  configFields?: EventPageConfigFieldData;
  /** Event-owned fields that must commit or roll back with the page config. */
  eventFields?: EventSizzleFieldData;
}): Promise<{
  config: EventPageConfigRecord;
  sections: EventPageSectionDto[];
  configUpdatedAt: string;
}> {
  const sectionRows = args.orderedSections.map((entry, index) => ({
    eventId: args.eventId,
    sectionKey: entry.key,
    position: index,
    isVisible: entry.visible !== false,
  }));
  const sectionDtos: EventPageSectionDto[] = args.orderedSections.map(
    (entry, index) => ({
      sectionKey: entry.key,
      position: index,
      isVisible: entry.visible !== false,
    })
  );

  return prisma.$transaction(async (tx) => {
    const existing = await tx.eventPageConfig.findUnique({
      where: { eventId: args.eventId },
      select: { updatedAt: true },
    });

    if (!sameInstant(existing?.updatedAt ?? null, args.expectedUpdatedAt)) {
      throw new Error(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
    }

    // Canonical rows + legacy JSON in the same transaction.
    await tx.eventPageSection.deleteMany({ where: { eventId: args.eventId } });
    await tx.eventPageSection.createMany({ data: sectionRows });

    let config: EventPageConfigRecord;

    if (existing) {
      // Conditional updateMany: fails if another writer advanced updatedAt
      // after our findUnique above (second line of defence inside the tx).
      const updated = await tx.eventPageConfig.updateMany({
        where: {
          eventId: args.eventId,
          updatedAt: existing.updatedAt,
        },
        data: {
          sections: args.orderedSections,
          ...(args.configFields ?? {}),
        },
      });
      if (updated.count !== 1) {
        throw new Error(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
      }
      config = await tx.eventPageConfig.findUniqueOrThrow({
        where: { eventId: args.eventId },
      });
    } else {
      try {
        config = await tx.eventPageConfig.create({
          data: {
            eventId: args.eventId,
            sections: args.orderedSections,
            ...(args.configFields ?? {}),
          },
        });
      } catch (error) {
        // Concurrent first-create: unique on eventId — treat as conflict.
        const code =
          error && typeof error === 'object' && 'code' in error
            ? (error as { code?: unknown }).code
            : undefined;
        if (code === 'P2002') {
          throw new Error(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
        }
        throw error;
      }
    }

    if (args.eventFields && Object.keys(args.eventFields).length > 0) {
      await tx.event.update({
        where: { id: args.eventId },
        data: args.eventFields,
      });
    }

    return {
      config,
      sections: sectionDtos,
      configUpdatedAt: config.updatedAt.toISOString(),
    };
  });
}

/**
 * Sanitize travel content with the same helper as public reads, leaving parking on
 * Venue.parkingInfo. Full-form callers may replace via upsert, but read-merge-write callers must
 * supply expectedUpdatedAt, including null for a missing row, so concurrent edits cannot restore
 * stale omitted fields.
 */
export async function writeEventTravelContent(
  eventId: string,
  raw: unknown,
  opts: { expectedUpdatedAt?: Date | null } = {}
): Promise<{ travelContent: EventTravelContent; updatedAt: Date }> {
  const sanitized = sanitizeTravelContent(raw);
  const payload = sanitized as unknown as Prisma.InputJsonValue;

  if (opts.expectedUpdatedAt === undefined) {
    const updated = await prisma.eventPageConfig.upsert({
      where: { eventId },
      create: { eventId, travelContent: payload },
      update: { travelContent: payload },
      select: { travelContent: true, updatedAt: true },
    });
    return { travelContent: sanitized, updatedAt: updated.updatedAt };
  }

  const expected = opts.expectedUpdatedAt;
  return prisma.$transaction(async (tx) => {
    const existing = await tx.eventPageConfig.findUnique({
      where: { eventId },
      select: { updatedAt: true },
    });
    if (!sameInstant(existing?.updatedAt ?? null, expected)) {
      throw new Error(EVENT_TRAVEL_CONTENT_CONFLICT_MESSAGE);
    }

    if (existing) {
      // Conditional updateMany: fails if another writer advanced updatedAt
      // after our findUnique above (second line of defence inside the tx).
      const updated = await tx.eventPageConfig.updateMany({
        where: { eventId, updatedAt: existing.updatedAt },
        data: { travelContent: payload },
      });
      if (updated.count !== 1) {
        throw new Error(EVENT_TRAVEL_CONTENT_CONFLICT_MESSAGE);
      }
      const row = await tx.eventPageConfig.findUniqueOrThrow({
        where: { eventId },
        select: { updatedAt: true },
      });
      return { travelContent: sanitized, updatedAt: row.updatedAt };
    }

    try {
      const row = await tx.eventPageConfig.create({
        data: { eventId, travelContent: payload },
        select: { updatedAt: true },
      });
      return { travelContent: sanitized, updatedAt: row.updatedAt };
    } catch (error) {
      // Concurrent first-create: unique on eventId — treat as conflict.
      const code =
        error && typeof error === 'object' && 'code' in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (code === 'P2002') {
        throw new Error(EVENT_TRAVEL_CONTENT_CONFLICT_MESSAGE);
      }
      throw error;
    }
  });
}
