'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
// Share validation and the concurrency-guarded writer with MCP so both entry points apply identical
// rules.
import {
  EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE,
  normalizeEventPageConfigFields,
  parseExpectedUpdatedAt,
  sameInstant,
  writeEventPageSectionsAtomically,
  type EventPageSectionDto,
} from "@/lib/event-page-config-write";

export type { EventPageSectionDto };

export type EventPageConfigUpdateInput = {
  sections: Array<{ key: string; visible: boolean }>;
  heroHeadline: string | null;
  heroSubhead: string | null;
  heroCtaLabel: string | null;
  heroCtaHref: string | null;
  aboutBody: string | null;
  logoUrl: string | null;
  heroImageUrl: string | null;
  /**
   * Allow optional site-relative or HTTPS hero video and poster URLs for older callers. Omitted
   * values normalize to null, retaining an image-only hero.
   */
  heroVideoUrl?: string | null;
  heroPosterUrl?: string | null;
  accentColor: string | null;
  /**
   * Store sizzle media on Event and omit its public section when empty. Preserve existing values when
   * keys are omitted, while supplied values including null explicitly update them.
   */
  sizzleVideoUrl?: string | null;
  sizzlePosterUrl?: string | null;
  /**
   * ISO timestamp of `EventPageConfig.updatedAt` the client last observed, or
   * `null` when no config row exists yet. Required for concurrency control.
   */
  expectedUpdatedAt: string | null;
};

export type EventPageSectionsWriteResult = {
  sections: EventPageSectionDto[];
  /** ISO of EventPageConfig.updatedAt after this write — next OCC token. */
  configUpdatedAt: string;
};

/**
 * Write EventPageConfig and canonical EventPageSection order and visibility atomically under
 * event-management authorization, rejecting stale expectedUpdatedAt values. Update Event sizzle
 * fields only when supplied so older callers preserve existing media.
 */

export async function updateEventPageConfig(
  eventId: string,
  data: EventPageConfigUpdateInput
) {
  await requireEventPermission("event:manage", { eventId });

  const expectedUpdatedAt = parseExpectedUpdatedAt(data.expectedUpdatedAt);

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true, eventType: true, pageConfig: { select: { heroCtaHref: true } } },
  });
  if (!event) {
    throw new Error('Event not found');
  }

  const { parseSectionConfig } = await import('@/lib/event-page-config');
  // Normalize through the pure parser: unknown keys drop; missing defaults append.
  const orderedSections = parseSectionConfig(
    Array.isArray(data.sections) ? data.sections : null,
    event.eventType
  );

  // Normalize through the same validation module used by MCP tools.
  const { configFields, eventFields } = normalizeEventPageConfigFields(data, event.pageConfig?.heroCtaHref);

  const { config } = await writeEventPageSectionsAtomically({
    eventId: event.id,
    orderedSections,
    expectedUpdatedAt,
    configFields,
    eventFields,
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  revalidatePath(`/events/${event.slug}`);
  return config;
}

/**
 * Require a complete known section ordering under event-management authorization, materializing
 * defaults when no rows exist. Preserve visibility from the earlier event read, and reject stale
 * expectedUpdatedAt values in the atomic writer so concurrent edits cannot overwrite newer changes.
 */

export async function reorderEventPageSections(
  eventId: string,
  orderedKeys: string[],
  expectedUpdatedAt: string | null
): Promise<EventPageSectionsWriteResult> {
  await requireEventPermission("event:manage", { eventId });

  const expected = parseExpectedUpdatedAt(expectedUpdatedAt);

  if (!Array.isArray(orderedKeys) || orderedKeys.length === 0) {
    throw new Error('orderedKeys is required.');
  }

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      eventType: true,
      pageConfig: { select: { sections: true, updatedAt: true } },
      pageSections: {
        orderBy: [{ position: 'asc' }, { sectionKey: 'asc' }],
        select: { sectionKey: true, position: true, isVisible: true },
      },
    },
  });
  if (!event) {
    throw new Error('Event not found');
  }

  const {
    parseSectionConfig,
    resolveSectionEntries,
    EVENT_PAGE_SECTION_KEYS,
  } = await import('@/lib/event-page-config');

  const knownKeySet = new Set<string>(EVENT_PAGE_SECTION_KEYS);
  const uniqueOrdered = new Set(orderedKeys);
  if (
    orderedKeys.length !== EVENT_PAGE_SECTION_KEYS.length ||
    uniqueOrdered.size !== orderedKeys.length ||
    orderedKeys.some((key) => !knownKeySet.has(key))
  ) {
    throw new Error(
      'orderedKeys must list every known public-page section key exactly once.'
    );
  }

  // Cheap pre-check so we fail before building the write payload; the
  // transaction re-checks under the updateMany guard.
  if (
    !sameInstant(event.pageConfig?.updatedAt ?? null, expected)
  ) {
    throw new Error(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
  }

  const current = resolveSectionEntries(
    event.pageSections,
    event.pageConfig?.sections ?? null,
    event.eventType
  );
  const visibility = new Map(current.map((e) => [e.key, e.visible] as const));
  const orderedSections = orderedKeys.map((key) => ({
    key,
    visible:
      visibility.get(key as (typeof EVENT_PAGE_SECTION_KEYS)[number]) !== false,
  }));

  const normalized = parseSectionConfig(orderedSections, event.eventType);
  const written = await writeEventPageSectionsAtomically({
    eventId: event.id,
    orderedSections: normalized,
    expectedUpdatedAt: expected,
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  revalidatePath(`/events/${event.slug}`);

  return {
    sections: written.sections,
    configUpdatedAt: written.configUpdatedAt,
  };
}

/**
 * Toggle only a recognized section under event-management authorization, materializing the full
 * default set when needed. Reject stale expectedUpdatedAt values to protect concurrent editor tabs.
 */

export async function setEventPageSectionVisibility(
  eventId: string,
  sectionKey: string,
  isVisible: boolean,
  expectedUpdatedAt: string | null
): Promise<EventPageSectionsWriteResult> {
  await requireEventPermission("event:manage", { eventId });

  const expected = parseExpectedUpdatedAt(expectedUpdatedAt);

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      eventType: true,
      pageConfig: { select: { sections: true, updatedAt: true } },
      pageSections: {
        orderBy: [{ position: 'asc' }, { sectionKey: 'asc' }],
        select: { sectionKey: true, position: true, isVisible: true },
      },
    },
  });
  if (!event) {
    throw new Error('Event not found');
  }

  const {
    parseSectionConfig,
    resolveSectionEntries,
    EVENT_PAGE_SECTION_KEYS,
  } = await import('@/lib/event-page-config');

  const knownKeySet = new Set<string>(EVENT_PAGE_SECTION_KEYS);
  if (typeof sectionKey !== 'string' || !knownKeySet.has(sectionKey)) {
    throw new Error('Unknown public-page section key.');
  }
  if (typeof isVisible !== 'boolean') {
    throw new Error('isVisible must be a boolean.');
  }

  if (
    !sameInstant(event.pageConfig?.updatedAt ?? null, expected)
  ) {
    throw new Error(EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE);
  }

  const current = resolveSectionEntries(
    event.pageSections,
    event.pageConfig?.sections ?? null,
    event.eventType
  );
  const orderedSections = current.map((entry) =>
    entry.key === sectionKey
      ? { key: entry.key, visible: isVisible }
      : { key: entry.key, visible: entry.visible }
  );
  const normalized = parseSectionConfig(orderedSections, event.eventType);

  const written = await writeEventPageSectionsAtomically({
    eventId: event.id,
    orderedSections: normalized,
    expectedUpdatedAt: expected,
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  revalidatePath(`/events/${event.slug}`);

  return {
    sections: written.sections,
    configUpdatedAt: written.configUpdatedAt,
  };
}

// Curated attendee logos populate the public hero marquee; an empty list omits it rather than
// rendering placeholder content.
