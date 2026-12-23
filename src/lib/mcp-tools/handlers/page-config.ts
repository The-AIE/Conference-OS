/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "../../db";
import { type McpAuthContext } from "../../mcp-acl";
import { parseSectionConfig, resolveSectionEntries } from "../../event-page-config";
import {
  normalizeEventPageConfigFields,
  parseExpectedUpdatedAt,
  writeEventPageSectionsAtomically,
  type EventPageConfigContentInput,
} from "../../event-page-config-write";
import { audit, reqStr } from "../_shared";

// Define the event page fields that MCP can read or update.

const EVENT_PAGE_CONFIG_FIELDS = [
  "heroHeadline",
  "heroSubhead",
  "heroCtaLabel",
  "heroCtaHref",
  "aboutBody",
  "logoUrl",
  "heroImageUrl",
  "heroVideoUrl",
  "heroPosterUrl",
  "accentColor",
] as const;

const EVENT_SIZZLE_FIELDS = ["sizzleVideoUrl", "sizzlePosterUrl"] as const;

/** Read an optional text field: absent → undefined; must be string or null. */
function optTextOrNull(
  params: Record<string, unknown>,
  key: string
): string | null | undefined {
  if (!(key in params) || params[key] === undefined) return undefined;
  const v = params[key];
  if (v === null || typeof v === "string") return v;
  throw new Error(`${key} must be a string or null`);
}

/**
 * Best-effort ISR invalidation so an API edit shows on the public page right
 * away. Outside a request scope the call throws; the page is `revalidate = 60`
 * anyway, so a swallowed failure only delays visibility by up to a minute.
 */
async function revalidateEventPage(slug: string): Promise<void> {
  try {
    const { revalidatePath } = await import("next/cache");
    revalidatePath(`/events/${slug}`);
    revalidatePath(`/organizer/events/${slug}/settings`);
  } catch {
    // ISR fallback covers it.
  }
}
export { optTextOrNull, revalidateEventPage };


export async function updateEventPageConfigTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const evId = eventId ?? reqStr(params, "eventId");
  const event = await prisma.event.findUnique({
    where: { id: evId },
    select: {
      id: true,
      slug: true,
      eventType: true,
      pageConfig: {
        select: {
          sections: true,
          updatedAt: true,
          heroHeadline: true,
          heroSubhead: true,
          heroCtaLabel: true,
          heroCtaHref: true,
          aboutBody: true,
          logoUrl: true,
          heroImageUrl: true,
          heroVideoUrl: true,
          heroPosterUrl: true,
          accentColor: true,
        },
      },
      pageSections: {
        orderBy: [{ position: "asc" }, { sectionKey: "asc" }],
        select: { sectionKey: true, position: true, isVisible: true },
      },
    },
  });
  if (!event) throw new Error("Event not found");
  const existing = event.pageConfig;

  const provided: string[] = [];
  // PATCH semantics on top of the same full-record writer the admin UI uses:
  // fields the caller did not send keep their current value instead of being
  // nulled out.
  const merged: EventPageConfigContentInput = {};
  for (const key of EVENT_PAGE_CONFIG_FIELDS) {
    const v = optTextOrNull(params, key);
    if (v !== undefined) {
      merged[key] = v;
      provided.push(key);
    } else {
      merged[key] = existing?.[key] ?? null;
    }
  }
  // Sizzle lives on Event: only present keys are written (writer contract).
  for (const key of EVENT_SIZZLE_FIELDS) {
    const v = optTextOrNull(params, key);
    if (v !== undefined) {
      merged[key] = v;
      provided.push(key);
    }
  }

  const sectionsProvided = params.sections !== undefined && params.sections !== null;
  if (sectionsProvided) {
    if (!Array.isArray(params.sections)) {
      throw new Error("sections must be an array of { key, visible } entries");
    }
    provided.push("sections");
  }
  if (provided.length === 0) {
    throw new Error("No updatable event page fields provided");
  }

  const orderedSections = sectionsProvided
    ? parseSectionConfig(params.sections, event.eventType)
    : resolveSectionEntries(
        event.pageSections,
        existing?.sections ?? null,
        event.eventType
      );

  // Concurrency: honour an explicit expectedUpdatedAt exactly like the admin
  // UI; when omitted, pin to the row we just read so a concurrent edit still
  // surfaces as a conflict instead of being silently overwritten.
  const expectedRaw = params.expectedUpdatedAt;
  let expectedUpdatedAt: Date | null;
  if (expectedRaw === undefined) {
    expectedUpdatedAt = existing?.updatedAt ?? null;
  } else if (expectedRaw === null || typeof expectedRaw === "string") {
    expectedUpdatedAt = parseExpectedUpdatedAt(expectedRaw);
  } else {
    throw new Error("expectedUpdatedAt must be an ISO timestamp or null.");
  }

  const { configFields, eventFields } = normalizeEventPageConfigFields(merged, existing?.heroCtaHref);
  const { config, sections } = await writeEventPageSectionsAtomically({
    eventId: evId,
    orderedSections,
    expectedUpdatedAt,
    configFields,
    eventFields,
  });

  await revalidateEventPage(event.slug);
  await audit(ctx, "MCP_UPDATE_EVENT_PAGE_CONFIG", "event_page_config", config.id, {
    eventId: evId,
    fields: provided,
  });

  return {
    id: config.id,
    eventId: evId,
    heroHeadline: config.heroHeadline,
    heroSubhead: config.heroSubhead,
    heroCtaLabel: config.heroCtaLabel,
    heroCtaHref: config.heroCtaHref,
    aboutBody: config.aboutBody,
    logoUrl: config.logoUrl,
    heroImageUrl: config.heroImageUrl,
    heroVideoUrl: config.heroVideoUrl,
    heroPosterUrl: config.heroPosterUrl,
    accentColor: config.accentColor,
    ...eventFields,
    sections,
    updatedAt: config.updatedAt,
  };
}
