/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1956: the single write path for EventPageConfig content + travel content.
 *
 * Both the organizer admin server actions
 * (`src/app/(admin)/organizer/events/[slug]/settings/actions/{event-page,travel}.ts`)
 * and the MCP tools (`update_event_page_config`, `update_event_travel_content`)
 * call these functions, so validation and the concurrency-guarded transaction
 * cannot drift between the browser UI and the API. This module is deliberately
 * pure of Next.js request concerns (no `next/cache`, no auth) — callers own
 * their own gate (requireAdmin vs. MCP ACL) and their own revalidation.
 */
import { prisma } from './db';
import type { Prisma } from '@prisma/client';
import { normalizeOptionalHttpUrl } from './url-validation';
import {
  sanitizeTravelContent,
  type EventTravelContent,
} from './event-travel-content';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * #1213 / #1267: optimistic-concurrency failure when another tab/request
 * advanced EventPageConfig.updatedAt between the client's read and this write.
 * Same family of updateMany-with-guard as booth device bind / project-task
 * reminder claims — surface the conflict rather than silently overwriting.
 */
export const EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE =
  'Public page sections were updated elsewhere. Reload and try again.';

/**
 * #1956 round 2: a read-merge-write caller (the MCP PATCH tool) must not be
 * able to resurrect a field another writer just changed. Same guard family as
 * above, scoped to the travel JSON.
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
   * #917: per-event sizzle reel lives on Event, not EventPageConfig. Omitted
   * keys leave the existing Event values untouched; present keys (including
   * null) are written.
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
  data: EventPageConfigContentInput
): { configFields: EventPageConfigFieldData; eventFields: EventSizzleFieldData } {
  const accentColor = data.accentColor?.trim() || null;
  if (accentColor && !HEX_COLOR_RE.test(accentColor)) {
    throw new Error('Accent color must be a hex value like #ef8b39');
  }

  // Relative paths (e.g. /events/slug/register) are valid CTA targets.
  let heroCtaHref = emptyToNull(data.heroCtaHref);
  if (heroCtaHref && !heroCtaHref.startsWith('/')) {
    heroCtaHref = normalizeOptionalHttpUrl(heroCtaHref, {
      label: 'Hero CTA URL',
    });
  }

  const logoUrl = normalizeOptionalHttpUrl(emptyToNull(data.logoUrl), {
    label: 'Public page logo URL',
    kind: 'image',
  });
  const heroImageUrl = normalizeOptionalHttpUrl(emptyToNull(data.heroImageUrl), {
    label: 'Hero image URL',
    kind: 'image',
  });
  // #1182: hero background video + poster. Allow site-relative asset paths
  // (e.g. /events/slug/hero.mp4) the same way the sizzle fields do, so seeded
  // assets are saveable; absolute values go through the SSRF-safe normalizer.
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

  // #917: only touch Event sizzle columns the caller actually sent.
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
 * #9: sanitize + write `EventPageConfig.travelContent`. The same pure
 * `sanitizeTravelContent` the public page and dispatch scan use, so read and
 * write paths can never disagree on what a valid hotel block looks like.
 * Parking is deliberately NOT writable here — it stays on `Venue.parkingInfo`.
 *
 * Two write modes, chosen by the caller's contract:
 * - `expectedUpdatedAt` omitted → full-replace upsert (the organizer form,
 *   which always submits the complete travel content; unchanged behaviour).
 * - `expectedUpdatedAt` given (Date, or null for "no row yet") → the write is
 *   conditioned on `EventPageConfig.updatedAt` still matching, inside one
 *   transaction. A read-merge-write caller (the MCP PATCH tool) MUST use this
 *   mode: without it, two concurrent partial edits both succeed and the later
 *   one restores the earlier one's omitted field to its old value (#1956 r2).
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
