'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { normalizeOptionalHttpUrl } from "@/lib/url-validation";

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * #1213 / #1267: optimistic-concurrency failure when another tab/request
 * advanced EventPageConfig.updatedAt between the client's read and this write.
 * Same family of updateMany-with-guard as booth device bind / project-task
 * reminder claims — surface the conflict rather than silently overwriting.
 * Not exported: "use server" modules may only export async functions.
 */

const EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE =
  'Public page sections were updated elsewhere. Reload and try again.';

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

export type EventPageSectionDto = {
  sectionKey: string;
  position: number;
  isVisible: boolean;
};

export type EventPageSectionsWriteResult = {
  sections: EventPageSectionDto[];
  /** ISO of EventPageConfig.updatedAt after this write — next OCC token. */
  configUpdatedAt: string;
};

function parseExpectedUpdatedAt(value: string | null): Date | null {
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

function sameInstant(a: Date | null | undefined, b: Date | null): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return a.getTime() === b.getTime();
}

type OrderedSectionEntry = { key: string; visible: boolean };

type EventPageConfigFieldData = {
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

type EventSizzleFieldData = {
  sizzleVideoUrl?: string | null;
  sizzlePosterUrl?: string | null;
};

/**
 * Atomically dual-write canonical EventPageSection rows + legacy
 * EventPageConfig.sections JSON under an updatedAt optimistic-concurrency
 * guard. One transaction covers both stores so they cannot diverge; a stale
 * expectedUpdatedAt fails with EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE rather
 * than clobbering a newer reorder/visibility mutation.
 */

async function writeEventPageSectionsAtomically(args: {
  eventId: string;
  orderedSections: OrderedSectionEntry[];
  expectedUpdatedAt: Date | null;
  configFields?: EventPageConfigFieldData;
  /** Event-owned fields that must commit or roll back with the page config. */
  eventFields?: EventSizzleFieldData;
}): Promise<{
  config: {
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

    let config: {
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
 * Normalize an optional public media URL: empty → null; site-relative path
 * (`/events/…/sizzle.mp4`) kept as-is (seeded assets); absolute HTTPS
 * normalized via the shared SSRF-safe helper. Matches Organization sizzle
 * field rules so `/events/ai-space-jam/sizzle.mp4` is saveable.
 */

function normalizeOptionalUrlOrSitePath(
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
    if (/[\s\u0000-\u001f\u007f-\u009f]/u.test(trimmed)) {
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
  await requireAdmin();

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

  const accentColor = data.accentColor?.trim() || null;
  if (accentColor && !HEX_COLOR_RE.test(accentColor)) {
    throw new Error('Accent color must be a hex value like #ef8b39');
  }

  const emptyToNull = (value: string | null | undefined) => {
    if (value == null) return null;
    const t = value.trim();
    return t.length > 0 ? t : null;
  };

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

  // #917: only touch Event sizzle columns the client actually sent.
  const sizzleUpdate: {
    sizzleVideoUrl?: string | null;
    sizzlePosterUrl?: string | null;
  } = {};
  if (data.sizzleVideoUrl !== undefined) {
    sizzleUpdate.sizzleVideoUrl = normalizeOptionalUrlOrSitePath(
      data.sizzleVideoUrl,
      'Sizzle reel URL',
      'image'
    );
  }
  if (data.sizzlePosterUrl !== undefined) {
    sizzleUpdate.sizzlePosterUrl = normalizeOptionalUrlOrSitePath(
      data.sizzlePosterUrl,
      'Sizzle poster URL',
      'image'
    );
  }

  const { config } = await writeEventPageSectionsAtomically({
    eventId: event.id,
    orderedSections,
    expectedUpdatedAt,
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
    eventFields: sizzleUpdate,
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
  await requireAdmin();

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
  await requireAdmin();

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
