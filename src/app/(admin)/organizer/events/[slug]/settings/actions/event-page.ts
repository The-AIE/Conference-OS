'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
// #1956: validation + the concurrency-guarded writer live in a shared module so
// the MCP tools and this server action can never drift from one another.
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
   * #1182: optional hero background video + poster (site-path or https).
   * Optional on the wire so older callers that predate these columns compile;
   * when omitted they normalize to null (image-only hero).
   */
  heroVideoUrl?: string | null;
  heroPosterUrl?: string | null;
  accentColor: string | null;
  /**
   * #917: per-event sizzle reel. Stored on Event (not EventPageConfig) so the
   * public page can omit the section when empty. Optional on the wire so older
   * callers that only touch page-config fields leave existing sizzle values
   * alone; when present (including null), Event is updated.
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
 * Upsert the per-event public landing page configuration (#318 / #1213).
 * One EventPageConfig row per event; section order/visibility also written as
 * EventPageSection rows (canonical) in the same transaction. Requires admin.
 * Rejects stale writes via expectedUpdatedAt (#1267).
 *
 * #917: when sizzleVideoUrl / sizzlePosterUrl are present on the input, also
 * updates Event (fields live on Event, not EventPageConfig). Omitted keys
 * leave existing Event sizzle values unchanged.
 */

export async function updateEventPageConfig(
  eventId: string,
  data: EventPageConfigUpdateInput
) {
  await requireEventPermission("event:manage", { eventId });

  const expectedUpdatedAt = parseExpectedUpdatedAt(data.expectedUpdatedAt);

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true, eventType: true },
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

  // #1956: identical validation to the MCP tools (shared module).
  const { configFields, eventFields } = normalizeEventPageConfigFields(data);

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
 * Reorder public landing sections for an event (#1213).
 * `orderedKeys` is the full list of known section keys in the desired order.
 * Unknown keys are rejected. Materializes rows from defaults/JSON if none exist.
 * Requires admin (same gate as neighbouring settings actions).
 * Visibility is re-read inside the write transaction; expectedUpdatedAt closes
 * the multi-tab stale-write window (#1267).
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
 * Toggle visibility of one public landing section (#1213). Materializes the
 * full section set if no rows exist yet. Unknown keys are rejected.
 * Requires admin (same gate as neighbouring settings actions).
 * expectedUpdatedAt closes the multi-tab stale-write window (#1267).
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

// ─── ATTENDEE ORGANIZATIONS (#322) ───────────────────────────
// Curated logos for the public event hero marquee. Empty list → marquee
// omitted on the public page (never placeholder content).
