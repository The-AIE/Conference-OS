/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "../db";
import type { Prisma, SessionType } from "@prisma/client";
import { eventInScope, isContentOnlyPrincipal, mcpAuditActor, type McpAuthContext } from "../mcp-acl";
import { notifyCfpStatusChange } from "../cfp-comms";
import { mintApiKey } from "../api-keys";
import { buildSegmentRegistrationWhere } from "../segments";
import { invalidatePublicTicketRemainingCounts } from "../public-ticket-remaining-cache";
import { writeSessionPrimaryWithLineupSync } from "../session-speaker-service";
import {
  assertSessionRoomPlacement,
  ScheduleMutationError,
  validateSessionRelations,
} from "../schedule-service";
import { CFP_STATUSES, EVENT_STATUSES, SESSION_TYPES, str, reqStr, optDate, buildPatch, audit, MAX_SEGMENT_SAMPLE, clampSegmentSampleSize } from "./_shared";
// #1956: EventPageConfig writes share validation + the guarded transaction
// with the organizer admin server actions — never a parallel implementation.
import { parseSectionConfig, resolveSectionEntries } from "../event-page-config";
import {
  normalizeEventPageConfigFields,
  parseExpectedUpdatedAt,
  writeEventPageSectionsAtomically,
  writeEventTravelContent,
  type EventPageConfigContentInput,
} from "../event-page-config-write";
import { sanitizeTravelContent } from "../event-travel-content";
import {
  buildOrganizationHomepageData,
  ORGANIZATION_HOMEPAGE_TEXT_FIELDS,
  writeOrganizationHomepage,
  type OrganizationHomepagePatchInput,
} from "../organization-homepage-write";
// #1970: HomepageSection writes share the organizer actions' transactions.
import {
  addHomepageSectionByKey,
  parseHomepageOrderEntries,
  setHomepageOrderByKey,
  updateHomepageSectionConfigByKey,
} from "../homepage-write";
// update_event date changes share the Event Details action's plan (#1193).
import { planEventDateChange, readEventDatePatch, resolveEventDates } from "../event-date-change";
import { withSerializableRetry } from "../prisma-retry";
// #1983: the icon token list is pure data shared with the TRACKS renderer.
import { isTrackIconToken, TRACK_ICON_TOKENS } from "../../components/homepage/track-icon-tokens";

export {
  whoami,
  getEventInfo,
  listSessions,
  listSpeakers,
  getRegistrationStatus,
  searchFaq,
  getVenueInfo,
  listSponsors,
} from "./handlers/reads";

export {
  listSavedSegments,
  evaluateSavedSegment,
} from "./handlers/segments";

export {
  updateSpeaker,
} from "./handlers/speakers";

export {
  createSession,
  updateSession,
} from "./handlers/sessions";

export {
  listCfpSubmissions,
  setCfpStatus,
} from "./handlers/cfp";

export {
  updateEventPageConfigTool,
} from "./handlers/page-config";

export {
  updateEvent,
} from "./handlers/events";

export {
  updateOrganizationHomepageTool,
} from "./handlers/organization-homepage";

export {
  addHomepageSectionTool,
  setHomepageOrderTool,
  updateHomepageSectionConfigTool,
} from "./handlers/homepage-sections";

export {
  updateEventTravelContentTool,
} from "./handlers/travel";

export {
  TRACK_MARKETING_DESCRIPTION_MAX,
  listTracks,
  updateTrack,
} from "./handlers/tracks";


export async function upsertFaq(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const evId = eventId ?? reqStr(params, "eventId");
  const id = str(params.id);

  if (id) {
    const existing = await prisma.faqItem.findUnique({
      where: { id },
      select: { eventId: true },
    });
    if (!existing) throw new Error("FAQ item not found");
    if (!eventInScope(ctx, existing.eventId)) {
      throw new Error("FAQ item is outside this API key's event scope");
    }
    const patch = buildPatch(params, {
      question: (v) => str(v),
      answer: (v) => str(v),
      category: (v) => str(v),
      isPublished: (v) => (typeof v === "boolean" ? v : undefined),
      displayOrder: (v) => (typeof v === "number" ? Math.trunc(v) : undefined),
    });
    const updated = await prisma.faqItem.update({
      where: { id },
      data: patch as Prisma.FaqItemUpdateInput,
      select: { id: true, question: true, isPublished: true },
    });
    await audit(ctx, "MCP_UPDATE_FAQ", "faq_item", id, { eventId: evId, patch });
    return updated;
  }

  const created = await prisma.faqItem.create({
    data: {
      eventId: evId,
      question: reqStr(params, "question"),
      answer: reqStr(params, "answer"),
      category: str(params.category),
      isPublished: typeof params.isPublished === "boolean" ? params.isPublished : true,
      displayOrder: typeof params.displayOrder === "number" ? Math.trunc(params.displayOrder) : 0,
    },
    select: { id: true, question: true, isPublished: true },
  });
  await audit(ctx, "MCP_CREATE_FAQ", "faq_item", created.id, { eventId: evId });
  return created;
}

// ═════════════════════════════════════════════════════════
//  CONFERENCE-OS-ADMIN TOOLS  (tier: system)
// ═════════════════════════════════════════════════════════

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export async function listAllEvents() {
  return prisma.event.findMany({
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      startDate: true,
      endDate: true,
    },
    orderBy: { startDate: "desc" },
  });
}

export async function createEvent(params: Record<string, unknown>, ctx: McpAuthContext) {
  const name = reqStr(params, "name");
  const startDate = optDate(params.startDate);
  const endDate = optDate(params.endDate);
  if (!startDate || !endDate) throw new Error("startDate and endDate (ISO dates) are required");
  const slug = str(params.slug) || slugify(name);
  const status = str(params.status) || "DRAFT";
  if (!(EVENT_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`Invalid status. One of: ${EVENT_STATUSES.join(", ")}`);
  }

  const created = await prisma.event.create({
    data: {
      name,
      slug,
      description: str(params.description),
      startDate,
      endDate,
      timezone: str(params.timezone) || "America/New_York",
      status: status as (typeof EVENT_STATUSES)[number],
    },
    select: { id: true, name: true, slug: true, status: true },
  });
  await audit(ctx, "MCP_CREATE_EVENT", "event", created.id, { name, slug });
  return created;
}

export async function createApiKeyTool(params: Record<string, unknown>, ctx: McpAuthContext) {
  const scopes =
    Array.isArray(params.scopes) && params.scopes.every((s) => typeof s === "string")
      ? (params.scopes as string[])
      : undefined;

  // Content-only human principals never mint keys (belt-and-suspenders; ACL
  // already blocks system tier for event_admin / Clerk mcpAdmin).
  if (isContentOnlyPrincipal(ctx)) {
    throw new Error("create_api_key is not available on the Clerk MCP path.");
  }

  const actor = mcpAuditActor(ctx);
  const result = await mintApiKey({
    name: str(params.name) ?? "",
    mcpRole: str(params.mcpRole) ?? "",
    eventId: str(params.eventId) ?? null,
    scopes,
    expiresInDays: typeof params.expiresInDays === "number" ? params.expiresInDays : null,
    createdBy: actor.actorId,
    actorType: actor.actorType,
  });
  if (!result.ok) throw new Error(result.error);

  return {
    ...result.key,
    token: result.token,
    warning: "Store this token now — it is shown only once and cannot be retrieved again.",
  };
}

// ─── Tool Registry ───────────────────────────────────────
