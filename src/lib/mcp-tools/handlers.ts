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

function rethrowSchedulePlacement(error: unknown): never {
  if (error instanceof ScheduleMutationError) {
    throw new Error(error.message);
  }
  throw error;
}

/**
 * The caller's own identity and how long the connection has left, so an agent
 * can say "your sign-in expires in 3 hours" instead of failing at the cliff.
 * Returns nothing secret: no key hash, prefix or token.
 */
export async function whoami(
  _params: Record<string, unknown>,
  ctx: McpAuthContext
) {
  const base = {
    principal: ctx.principalType ?? "API_KEY",
    role: ctx.role,
    eventId: ctx.eventId,
    scopes: ctx.scopes,
  };
  if (isContentOnlyPrincipal(ctx)) {
    // Clerk session/JWT: the session lifetime is owned by Clerk, not by us.
    return {
      ...base,
      userId: ctx.clerkUserId ?? null,
      expiresAt: null,
      secondsRemaining: null,
      note: "Signed in through Clerk; the session lifetime is managed by Clerk.",
    };
  }
  const key = await prisma.apiKey.findUnique({
    where: { id: ctx.keyId },
    select: { name: true, createdAt: true, expiresAt: true },
  });
  const expiresAt = key?.expiresAt ?? null;
  return {
    ...base,
    keyId: ctx.keyId,
    name: key?.name ?? null,
    issuedAt: key?.createdAt.toISOString() ?? null,
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
    secondsRemaining: expiresAt
      ? Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000))
      : null,
    note: expiresAt ? null : "This key does not expire.",
  };
}

export async function getEventInfo(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const event = await prisma.event.findUnique({
    where: { id: (eventId ?? reqStr(params, "eventId")) },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      startDate: true,
      endDate: true,
      status: true,
      eventFormat: true,
      totalCapacity: true,
      websiteUrl: true,
      hashtag: true,
      xHandle: true,
      linkedinUrl: true,
    },
  });
  if (!event) throw new Error("Event not found");
  return event;
}

export async function listSessions(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const where: Record<string, unknown> = {
    eventId: eventId ?? reqStr(params, "eventId"),
    isPublished: true,
  };
  if (params.trackId) where.trackId = params.trackId;
  if (params.date) {
    const day = new Date(params.date as string);
    const nextDay = new Date(day);
    nextDay.setDate(nextDay.getDate() + 1);
    where.startTime = { gte: day, lt: nextDay };
  }

  return prisma.session.findMany({
    where,
    select: {
      id: true,
      title: true,
      description: true,
      speakerName: true,
      startTime: true,
      endTime: true,
      sessionType: true,
      room: { select: { name: true, floor: true } },
      track: { select: { name: true, color: true } },
    },
    orderBy: { startTime: "asc" },
  });
}

export async function listSpeakers(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const sessions = await prisma.session.findMany({
    where: {
      eventId: eventId ?? reqStr(params, "eventId"),
      isPublished: true,
      speakerName: { not: null },
    },
    select: {
      speakerName: true,
      speakerBio: true,
      speakerPhoto: true,
      speakerXHandle: true,
      speakerLinkedin: true,
      title: true,
      sessionType: true,
    },
  });

  const speakerMap = new Map<
    string,
    {
      name: string;
      bio: string | null;
      photo: string | null;
      xHandle: string | null;
      linkedin: string | null;
      sessions: { title: string; type: string }[];
    }
  >();

  for (const s of sessions) {
    if (!s.speakerName) continue;
    const existing = speakerMap.get(s.speakerName);
    if (existing) {
      existing.sessions.push({ title: s.title, type: s.sessionType });
    } else {
      speakerMap.set(s.speakerName, {
        name: s.speakerName,
        bio: s.speakerBio,
        photo: s.speakerPhoto,
        xHandle: s.speakerXHandle,
        linkedin: s.speakerLinkedin,
        sessions: [{ title: s.title, type: s.sessionType }],
      });
    }
  }

  return Array.from(speakerMap.values());
}

export async function getRegistrationStatus(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const reg = await prisma.registration.findFirst({
    where: {
      eventId: eventId ?? reqStr(params, "eventId"),
      email: reqStr(params, "email"),
    },
    select: {
      id: true,
      status: true,
      firstName: true,
      lastName: true,
      ticketType: { select: { name: true } },
      checkInAt: true,
      createdAt: true,
    },
  });

  if (!reg) return { registered: false };
  return {
    registered: true,
    status: reg.status,
    name: `${reg.firstName} ${reg.lastName}`,
    ticketType: reg.ticketType.name,
    checkedIn: !!reg.checkInAt,
    registeredAt: reg.createdAt,
  };
}

export async function searchFaq(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const query = (params.query as string) || "";
  const items = await prisma.faqItem.findMany({
    where: {
      eventId: eventId ?? reqStr(params, "eventId"),
      isPublished: true,
      OR: query
        ? [
            { question: { contains: query, mode: "insensitive" } },
            { answer: { contains: query, mode: "insensitive" } },
          ]
        : undefined,
    },
    select: {
      question: true,
      answer: true,
      category: true,
    },
    orderBy: { displayOrder: "asc" },
  });
  return items;
}

export async function getVenueInfo(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const event = await prisma.event.findUnique({
    where: { id: eventId ?? reqStr(params, "eventId") },
    select: {
      venue: {
        select: {
          name: true,
          address: true,
          city: true,
          state: true,
          zip: true,
          country: true,
          website: true,
          mapUrl: true,
          parkingInfo: true,
          accessibilityInfo: true,
          wifiNetwork: true,
          wifiPassword: true,
          emergencyContact: true,
          floorPlanUrl: true,
          rooms: {
            where: { isActive: true },
            select: {
              name: true,
              capacity: true,
              roomType: true,
              floor: true,
              accessibleEntrance: true,
            },
          },
        },
      },
    },
  });

  if (!event?.venue) throw new Error("No venue configured for this event");
  return event.venue;
}

export async function listSponsors(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const sponsors = await prisma.eventSponsor.findMany({
    where: { eventId: eventId ?? reqStr(params, "eventId") },
    select: {
      sponsor: {
        select: {
          companyName: true,
          website: true,
          logoUrl: true,
          description: true,
        },
      },
      tier: {
        select: {
          name: true,
          displayOrder: true,
        },
      },
      logoUrl: true,
    },
    orderBy: { tier: { displayOrder: "asc" } },
  });

  return sponsors.map((es) => ({
    company: es.sponsor.companyName,
    website: es.sponsor.website,
    logo: es.logoUrl || es.sponsor.logoUrl,
    description: es.sponsor.description,
    tier: es.tier.name,
  }));
}

/**
 * List SavedSegments for an event (id, name, updatedAt). Read-only.
 * Event scoping is enforced by authorizeToolCall before this runs; event-scoped
 * keys inherit their event when eventId is omitted.
 */

export async function listSavedSegments(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const eid = eventId ?? reqStr(params, "eventId");

  const event = await prisma.event.findUnique({
    where: { id: eid },
    select: { id: true },
  });
  if (!event) throw new Error("Event not found");

  const segments = await prisma.savedSegment.findMany({
    where: { eventId: eid },
    select: {
      id: true,
      name: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: "desc" },
  });

  return {
    eventId: eid,
    segments: segments.map((s) => ({
      id: s.id,
      name: s.name,
      updatedAt: s.updatedAt.toISOString(),
    })),
  };
}

/**
 * Evaluate a SavedSegment (or inline dry-run definition) via #423's
 * buildSegmentRegistrationWhere / compileSegmentFilter only. Always returns
 * match count; sample is clamped to MAX_SEGMENT_SAMPLE (≤50) so agents cannot
 * dump large PII sets in one call.
 */

export async function evaluateSavedSegment(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const segmentId =
    typeof params.segmentId === "string" && params.segmentId
      ? params.segmentId
      : undefined;
  const hasInline = params.definition !== undefined && params.definition !== null;
  const sampleSize = clampSegmentSampleSize(params.sampleSize);

  if (!segmentId && !hasInline) {
    throw new Error("Provide segmentId or an inline definition");
  }
  if (segmentId && hasInline) {
    throw new Error("Provide either segmentId or definition, not both");
  }

  let resolvedEventId: string;
  let definition: unknown;
  let resolvedSegmentId: string | null = null;
  let segmentName: string | null = null;

  if (segmentId) {
    const segment = await prisma.savedSegment.findUnique({
      where: { id: segmentId },
      select: {
        id: true,
        name: true,
        eventId: true,
        definition: true,
      },
    });
    if (!segment) throw new Error("Segment not found");
    if (!eventInScope(ctx, segment.eventId)) {
      throw new Error("Segment is outside this API key's event scope");
    }
    // Explicit eventId (from args or key inheritance) must match the segment.
    if (eventId && eventId !== segment.eventId) {
      throw new Error("Segment does not belong to the given eventId");
    }
    const paramEventId = str(params.eventId);
    if (paramEventId && paramEventId !== segment.eventId) {
      throw new Error("Segment does not belong to the given eventId");
    }

    resolvedEventId = segment.eventId;
    definition = segment.definition;
    resolvedSegmentId = segment.id;
    segmentName = segment.name;
  } else {
    const eid = eventId ?? str(params.eventId) ?? null;
    if (!eid) {
      throw new Error("eventId is required when using an inline definition");
    }
    if (!eventInScope(ctx, eid)) {
      throw new Error("Event is outside this API key's event scope");
    }
    resolvedEventId = eid;
    definition = params.definition;
  }

  let where: Prisma.RegistrationWhereInput;
  try {
    where = buildSegmentRegistrationWhere(resolvedEventId, definition);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid segment definition";
    throw new Error(`Invalid segment definition: ${message}`);
  }

  const count = await prisma.registration.count({ where });

  let sample: Array<{ id: string; email: string }> = [];
  if (sampleSize > 0) {
    sample = await prisma.registration.findMany({
      where,
      select: { id: true, email: true },
      take: sampleSize,
      orderBy: { createdAt: "asc" },
    });
  }

  return {
    eventId: resolvedEventId,
    segmentId: resolvedSegmentId,
    segmentName,
    count,
    sampleSize: sample.length,
    sampleMax: MAX_SEGMENT_SAMPLE,
    sample,
  };
}

// ═════════════════════════════════════════════════════════
//  SPEAKER-ADMIN TOOLS  (tier: speaker)
// ═════════════════════════════════════════════════════════

const SPEAKER_FIELDS = {
  speakerName: (v: unknown) => str(v),
  speakerTitle: (v: unknown) => str(v),
  speakerCompany: (v: unknown) => str(v),
  speakerBio: (v: unknown) => str(v),
  speakerPhoto: (v: unknown) => str(v),
  speakerXHandle: (v: unknown) => str(v),
  speakerLinkedin: (v: unknown) => str(v),
} as const;

export async function updateSpeaker(params: Record<string, unknown>, ctx: McpAuthContext) {
  const sessionId = reqStr(params, "sessionId");
  const existing = await prisma.session.findUnique({
    where: { id: sessionId },
    select: {
      eventId: true,
      speakerName: true,
      speakerTitle: true,
      speakerCompany: true,
      speakerBio: true,
      speakerPhoto: true,
      speakerXHandle: true,
      speakerLinkedin: true,
    },
  });
  if (!existing) throw new Error("Session not found");
  if (!eventInScope(ctx, existing.eventId)) {
    throw new Error("Session is outside this API key's event scope");
  }
  const patch = buildPatch(params, SPEAKER_FIELDS);
  if (Object.keys(patch).length === 0) throw new Error("No speaker fields provided to update");

  // #2001 round 2: a different speaker clears the account link, atomically.
  // #159: the primary's lineup row follows in the same locked transaction.
  const updated = await writeSessionPrimaryWithLineupSync(
    sessionId,
    patch.speakerName as string | undefined,
    true,
    (tx, clearLink) =>
      tx.session.update({
        where: { id: sessionId },
        data: { ...(patch as Prisma.SessionUpdateInput), ...clearLink },
        select: {
          id: true,
          speakerName: true,
          speakerTitle: true,
          speakerCompany: true,
          speakerBio: true,
          speakerPhoto: true,
          speakerXHandle: true,
          speakerLinkedin: true,
        },
      }),
  );
  await audit(ctx, "MCP_UPDATE_SPEAKER", "session", sessionId, {
    eventId: existing.eventId,
    before: {
      speakerName: existing.speakerName,
      speakerTitle: existing.speakerTitle,
      speakerCompany: existing.speakerCompany,
      speakerBio: existing.speakerBio,
      speakerPhoto: existing.speakerPhoto,
      speakerXHandle: existing.speakerXHandle,
      speakerLinkedin: existing.speakerLinkedin,
    },
    after: updated,
  });
  return updated;
}

export async function listCfpSubmissions(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const evId = eventId ?? reqStr(params, "eventId");
  const status = str(params.status);
  if (status && !(CFP_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`Invalid status. One of: ${CFP_STATUSES.join(", ")}`);
  }
  return prisma.cfpSubmission.findMany({
    where: {
      eventId: evId,
      ...(status ? { status: status as (typeof CFP_STATUSES)[number] } : {}),
    },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      organization: true,
      talkTitle: true,
      talkFormat: true,
      talkLevel: true,
      status: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function setCfpStatus(params: Record<string, unknown>, ctx: McpAuthContext) {
  const submissionId = reqStr(params, "submissionId");
  const status = reqStr(params, "status");
  if (!(CFP_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`Invalid status. One of: ${CFP_STATUSES.join(", ")}`);
  }
  const notify = params.notify !== false;

  const existing = await prisma.cfpSubmission.findUnique({
    where: { id: submissionId },
    select: {
      eventId: true,
      status: true,
      talkTitle: true,
      email: true,
      firstName: true,
      lastName: true,
      talkFormat: true,
      talkLevel: true,
      event: { select: { name: true, slug: true } },
    },
  });
  if (!existing) throw new Error("CFP submission not found");
  if (!eventInScope(ctx, existing.eventId)) {
    throw new Error("CFP submission is outside this API key's event scope");
  }

  const updated = await prisma.cfpSubmission.update({
    where: { id: submissionId },
    data: { status: status as (typeof CFP_STATUSES)[number] },
    select: { id: true, talkTitle: true, status: true },
  });

  let emailed = false;
  if (notify) {
    const result = await notifyCfpStatusChange(
      {
        submissionId,
        eventId: existing.eventId,
        eventSlug: existing.event.slug,
        email: existing.email,
        firstName: existing.firstName,
        lastName: existing.lastName,
        talkTitle: existing.talkTitle,
        talkFormat: existing.talkFormat,
        talkLevel: existing.talkLevel,
        eventName: existing.event.name,
      },
      status,
      { triggeredBy: ctx.keyId }
    );
    emailed = result.emailed;
  }

  await audit(ctx, "MCP_SET_CFP_STATUS", "cfp_submission", submissionId, {
    eventId: existing.eventId,
    from: existing.status,
    to: status,
    emailed,
  });
  return { ...updated, emailed };
}

// ═════════════════════════════════════════════════════════
//  EVENT-ADMIN TOOLS  (tier: event)
// ═════════════════════════════════════════════════════════

export async function updateEvent(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const evId = eventId ?? reqStr(params, "eventId");
  const patch = buildPatch(params, {
    name: (v) => str(v),
    description: (v) => str(v),
    status: (v) => {
      const s = str(v);
      if (s && !(EVENT_STATUSES as readonly string[]).includes(s)) {
        throw new Error(`Invalid status. One of: ${EVENT_STATUSES.join(", ")}`);
      }
      return s;
    },
    timezone: (v) => str(v),
    websiteUrl: (v) => str(v),
    supportEmail: (v) => str(v),
    hashtag: (v) => str(v),
    xHandle: (v) => str(v),
    linkedinUrl: (v) => str(v),
    cfpOpen: (v) => (typeof v === "boolean" ? v : undefined),
    cfpCloseDate: (v) => optDate(v),
    scholarshipOpen: (v) => (typeof v === "boolean" ? v : undefined),
    ticketSaleOpen: (v) => (typeof v === "boolean" ? v : undefined),
    agentEnabled: (v) => (typeof v === "boolean" ? v : undefined),
    agentName: (v) => str(v),
    agentGreeting: (v) => str(v),
    totalCapacity: (v) => (typeof v === "number" ? Math.trunc(v) : undefined),
  });
  const datePatch = readEventDatePatch(params);
  const scheduleOnDateChange = params.scheduleOnDateChange;
  // The organizer UI can also answer "clear", which deletes every session
  // (purgeScheduleForDateChange). That purge is deliberately not reachable
  // from an API key: it stays a human decision behind the UI's confirmation.
  if (scheduleOnDateChange !== undefined && scheduleOnDateChange !== "keep") {
    throw new Error(
      'scheduleOnDateChange accepts only "keep"; clearing the schedule on a date change is only available in the organizer UI'
    );
  }
  if (Object.keys(patch).length === 0 && !datePatch) {
    throw new Error("No updatable event fields provided");
  }

  const { updated, previous } = await withSerializableRetry(async (tx) => {
    let previous: { startDate: Date; endDate: Date } | null = null;
    if (datePatch) {
      const existing = await tx.event.findUnique({
        where: { id: evId },
        select: { startDate: true, endDate: true, _count: { select: { sessions: true } } },
      });
      if (!existing) throw new Error("Event not found");
      const next = resolveEventDates(existing, datePatch);
      const plan = planEventDateChange(
        { ...existing, sessionCount: existing._count.sessions },
        next,
        "keep"
      );
      // Same #1193 gate as the Event Details form: moving days under an
      // existing schedule needs an explicit answer. plan.shouldClearSchedule
      // is always false here because only "keep" is accepted above.
      if (plan.needsScheduleConfirmation && scheduleOnDateChange !== "keep") {
        throw new Error(
          `This event has ${plan.sessionCount} sessions and the new dates move to different calendar days (UTC), which leaves the schedule on its current days. Send scheduleOnDateChange: "keep" to confirm.`
        );
      }
      previous = { startDate: existing.startDate, endDate: existing.endDate };
    }
    const updated = await tx.event.update({
      where: { id: evId },
      data: { ...patch, ...datePatch } as Prisma.EventUpdateInput,
      select: { id: true, name: true, slug: true, status: true, updatedAt: true },
    });
    return { updated, previous };
  });
  // Status/end-date changes can make a tier public or ineligible immediately.
  invalidatePublicTicketRemainingCounts();
  if (previous) await revalidateEventPage(updated.slug);
  await audit(ctx, "MCP_UPDATE_EVENT", "event", evId, {
    eventId: evId,
    patch: {
      ...patch,
      ...(datePatch?.startDate ? { startDate: datePatch.startDate.toISOString() } : {}),
      ...(datePatch?.endDate ? { endDate: datePatch.endDate.toISOString() } : {}),
    },
    ...(previous
      ? {
          previousStartDate: previous.startDate.toISOString(),
          previousEndDate: previous.endDate.toISOString(),
        }
      : {}),
  });
  return updated;
}

// ─── EventPageConfig (#1956) ─────────────────────────────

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

  const { configFields, eventFields } = normalizeEventPageConfigFields(merged);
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

/**
 * Best-effort ISR invalidation for the surfaces that render Organization
 * homepage fields: the root page, the organizer form, and the featured
 * event's page (which renders the composed homepage plan, #1973) — both the
 * new and the previous featured event, since the old one stops composing.
 */
async function revalidateOrganizationHomepage(
  slugs: readonly (string | null)[]
): Promise<void> {
  try {
    const { revalidatePath } = await import("next/cache");
    revalidatePath("/");
    revalidatePath("/organizer/organization");
    for (const slug of new Set(slugs)) {
      if (slug) revalidatePath(`/events/${slug}`);
    }
  } catch {
    // ISR fallback covers it.
  }
}

export async function updateOrganizationHomepageTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
) {
  const provided: string[] = [];
  const input: OrganizationHomepagePatchInput = { text: {} };
  for (const key of ORGANIZATION_HOMEPAGE_TEXT_FIELDS) {
    const v = optTextOrNull(params, key);
    if (v !== undefined) {
      input.text[key] = v;
      provided.push(key);
    }
  }
  const featuredEventId = optTextOrNull(params, "featuredEventId");
  if (featuredEventId !== undefined) {
    input.featuredEventId = featuredEventId;
    provided.push("featuredEventId");
  }
  if (params.featuredSpeakerNames !== undefined) {
    // null un-curates, same as an empty list.
    input.featuredSpeakerNames =
      params.featuredSpeakerNames === null ? [] : params.featuredSpeakerNames;
    provided.push("featuredSpeakerNames");
  }
  if (provided.length === 0) {
    throw new Error("No updatable organization homepage fields provided");
  }

  const built = buildOrganizationHomepageData(input);
  if ("errors" in built) {
    throw new Error(
      Object.entries(built.errors)
        .map(([field, message]) => `${field}: ${message}`)
        .join("; ")
    );
  }

  const org = await writeOrganizationHomepage(built.data);
  await revalidateOrganizationHomepage([
    org.featuredEvent?.slug ?? null,
    org.previousFeaturedEventSlug,
  ]);
  await audit(ctx, "MCP_UPDATE_ORGANIZATION_HOMEPAGE", "organization", org.id, {
    fields: provided,
  });

  return {
    id: org.id,
    heroHeadline: org.heroHeadline,
    heroSubhead: org.heroSubhead,
    sizzleVideoUrl: org.sizzleVideoUrl,
    sizzlePosterUrl: org.sizzlePosterUrl,
    heroBackgroundImageUrl: org.heroBackgroundImageUrl,
    heroBackgroundVideoUrl: org.heroBackgroundVideoUrl,
    heroBackgroundPosterUrl: org.heroBackgroundPosterUrl,
    parentSiteUrl: org.parentSiteUrl,
    parentSiteName: org.parentSiteName,
    featuredEventId: org.featuredEventId,
    featuredEventSlug: org.featuredEvent?.slug ?? null,
    featuredSpeakerNames: org.featuredSpeakerNames,
  };
}

/** Best-effort ISR invalidation for HomepageSection writes (root, editor, featured event page). */
async function revalidateHomepageSections(): Promise<void> {
  try {
    const { revalidatePath } = await import("next/cache");
    revalidatePath("/");
    revalidatePath("/organizer/organization/homepage");
    const org = await prisma.organization.findFirst({ select: { featuredEvent: { select: { slug: true } } } });
    if (org?.featuredEvent?.slug) revalidatePath(`/events/${org.featuredEvent.slug}`);
  } catch {
    // ISR fallback covers it.
  }
}

export async function addHomepageSectionTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
) {
  const { created, row } = await addHomepageSectionByKey({ key: params.key, type: params.type });
  const { key, type, orderIndex, isVisible, updatedAt } = row;
  if (created) {
    await revalidateHomepageSections();
    await audit(ctx, "MCP_ADD_HOMEPAGE_SECTION", "homepage_section", row.id, { key, type, orderIndex });
  }
  return { created, key, type, orderIndex, isVisible, updatedAt };
}

export async function setHomepageOrderTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
) {
  const saved = await setHomepageOrderByKey(parseHomepageOrderEntries(params.sections));
  await revalidateHomepageSections();
  await audit(ctx, "MCP_SET_HOMEPAGE_ORDER", "organization", saved.organizationId, {
    keys: saved.rows.map((row) => row.key),
    hiddenKeys: saved.rows.filter((row) => !row.isVisible).map((row) => row.key),
  });
  return { sections: saved.rows };
}

export async function updateHomepageSectionConfigTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
) {
  const key = reqStr(params, "key");
  const { config, expectedUpdatedAt } = params;
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("config must be a JSON object");
  }
  if (expectedUpdatedAt != null && typeof expectedUpdatedAt !== "string") {
    throw new Error("expectedUpdatedAt must be an ISO timestamp or null.");
  }
  // Omitted or null pins the updatedAt guard to the row read in the transaction.
  const expected = expectedUpdatedAt == null ? null : parseExpectedUpdatedAt(expectedUpdatedAt);
  const row = await updateHomepageSectionConfigByKey(key, config, expected);
  await revalidateHomepageSections();
  await audit(ctx, "MCP_UPDATE_HOMEPAGE_SECTION_CONFIG", "homepage_section", row.id, {
    key: row.key,
    type: row.type,
  });
  const { key: savedKey, type, orderIndex, isVisible, updatedAt } = row;
  return { key: savedKey, type, orderIndex, isVisible, config: row.config, updatedAt };
}

export async function updateEventTravelContentTool(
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
      pageConfig: { select: { travelContent: true, updatedAt: true } },
    },
  });
  if (!event) throw new Error("Event not found");

  const hotelsProvided = params.hotels !== undefined;
  const transitProvided = params.transitInfo !== undefined;
  if (!hotelsProvided && !transitProvided) {
    throw new Error("No updatable travel fields provided");
  }
  if (hotelsProvided && !Array.isArray(params.hotels)) {
    throw new Error("hotels must be an array of hotel blocks");
  }
  if (
    transitProvided &&
    params.transitInfo !== null &&
    typeof params.transitInfo !== "string"
  ) {
    throw new Error("transitInfo must be a string or null");
  }

  // PATCH: a transit-only edit keeps the existing hotel blocks and vice versa.
  // Because this is a read-merge-write, the write is pinned to the snapshot we
  // merged from (or to an explicit expectedUpdatedAt, like the admin UI): a
  // concurrent partial edit surfaces as a conflict instead of being undone.
  const existing = event.pageConfig;
  const current = sanitizeTravelContent(existing?.travelContent ?? null);
  const expectedRaw = params.expectedUpdatedAt;
  let expectedUpdatedAt: Date | null;
  if (expectedRaw === undefined) {
    expectedUpdatedAt = existing?.updatedAt ?? null;
  } else if (expectedRaw === null || typeof expectedRaw === "string") {
    expectedUpdatedAt = parseExpectedUpdatedAt(expectedRaw);
  } else {
    throw new Error("expectedUpdatedAt must be an ISO timestamp or null.");
  }
  const { travelContent, updatedAt } = await writeEventTravelContent(
    evId,
    {
      hotels: hotelsProvided ? params.hotels : current.hotels,
      transitInfo: transitProvided ? params.transitInfo : current.transitInfo,
    },
    { expectedUpdatedAt }
  );

  await revalidateEventPage(event.slug);
  await audit(ctx, "MCP_UPDATE_EVENT_TRAVEL_CONTENT", "event_page_config", evId, {
    eventId: evId,
    fields: [
      ...(hotelsProvided ? ["hotels"] : []),
      ...(transitProvided ? ["transitInfo"] : []),
    ],
  });

  return { eventId: evId, travelContent, updatedAt };
}

export async function createSession(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const evId = eventId ?? reqStr(params, "eventId");
  const title = reqStr(params, "title");
  const startTime = optDate(params.startTime);
  const endTime = optDate(params.endTime);
  if (!startTime || !endTime) throw new Error("startTime and endTime (ISO dates) are required");

  const sessionType = str(params.sessionType);
  if (sessionType && !(SESSION_TYPES as readonly string[]).includes(sessionType)) {
    throw new Error(`Invalid sessionType. One of: ${SESSION_TYPES.join(", ")}`);
  }

  const trackId = str(params.trackId);
  const roomId = str(params.roomId);
  await validateSessionRelations(evId, { trackId, roomId });
  try {
    await assertSessionRoomPlacement({
      eventId: evId,
      candidateId: `new:${evId}:${startTime.toISOString()}`,
      roomId: roomId ?? null,
      startTime,
      endTime,
      speakerName: str(params.speakerName) ?? null,
      sessionType: ((sessionType as (typeof SESSION_TYPES)[number]) ?? "TALK") as SessionType,
      title,
    });
  } catch (error) {
    rethrowSchedulePlacement(error);
  }

  const created = await prisma.session.create({
    data: {
      eventId: evId,
      title,
      startTime,
      endTime,
      description: str(params.description),
      speakerName: str(params.speakerName),
      speakerTitle: str(params.speakerTitle),
      speakerCompany: str(params.speakerCompany),
      speakerBio: str(params.speakerBio),
      sessionType: (sessionType as (typeof SESSION_TYPES)[number]) ?? "TALK",
      trackId,
      roomId,
      isPublished: typeof params.isPublished === "boolean" ? params.isPublished : false,
    },
    select: { id: true, title: true, startTime: true, endTime: true, isPublished: true },
  });
  await audit(ctx, "MCP_CREATE_SESSION", "session", created.id, { eventId: evId, title });
  return created;
}

export async function updateSession(params: Record<string, unknown>, ctx: McpAuthContext) {
  const sessionId = reqStr(params, "sessionId");
  const existing = await prisma.session.findUnique({
    where: { id: sessionId },
    select: {
      eventId: true,
      roomId: true,
      startTime: true,
      endTime: true,
      speakerName: true,
      sessionType: true,
      capacityOverride: true,
      title: true,
    },
  });
  if (!existing) throw new Error("Session not found");
  if (!eventInScope(ctx, existing.eventId)) {
    throw new Error("Session is outside this API key's event scope");
  }
  const patch = buildPatch(params, {
    title: (v) => str(v),
    description: (v) => str(v),
    startTime: (v) => optDate(v),
    endTime: (v) => optDate(v),
    isPublished: (v) => (typeof v === "boolean" ? v : undefined),
    sessionType: (v) => {
      const s = str(v);
      if (s && !(SESSION_TYPES as readonly string[]).includes(s)) {
        throw new Error(`Invalid sessionType. One of: ${SESSION_TYPES.join(", ")}`);
      }
      return s;
    },
    trackId: (v) => str(v),
    roomId: (v) => str(v),
    slidesUrl: (v) => str(v),
    recordingUrl: (v) => str(v),
    ...SPEAKER_FIELDS,
  });
  if (Object.keys(patch).length === 0) throw new Error("No updatable session fields provided");

  const nextRoomId =
    patch.roomId !== undefined ? (patch.roomId as string) : existing.roomId;
  const nextStart =
    patch.startTime !== undefined ? (patch.startTime as Date) : existing.startTime;
  const nextEnd =
    patch.endTime !== undefined ? (patch.endTime as Date) : existing.endTime;
  const nextSpeaker =
    patch.speakerName !== undefined
      ? (patch.speakerName as string)
      : existing.speakerName;
  const nextType =
    patch.sessionType !== undefined
      ? (patch.sessionType as SessionType)
      : existing.sessionType;
  const nextCapacity =
    patch.capacityOverride !== undefined
      ? (patch.capacityOverride as number | null)
      : existing.capacityOverride;
  const nextTitle = patch.title !== undefined ? (patch.title as string) : existing.title;

  await validateSessionRelations(existing.eventId, {
    trackId: patch.trackId !== undefined ? (patch.trackId as string) : undefined,
    roomId: nextRoomId,
  });
  try {
    await assertSessionRoomPlacement({
      eventId: existing.eventId,
      candidateId: sessionId,
      roomId: nextRoomId,
      startTime: nextStart,
      endTime: nextEnd,
      speakerName: nextSpeaker,
      sessionType: nextType,
      capacityOverride: nextCapacity,
      title: nextTitle,
    });
  } catch (error) {
    rethrowSchedulePlacement(error);
  }

  // #2001 round 2: a different speaker clears the account link, atomically.
  // #159: when speaker fields change, the primary's lineup row follows.
  const updated = await writeSessionPrimaryWithLineupSync(
    sessionId,
    patch.speakerName as string | undefined,
    Object.keys(patch).some((key) => key in SPEAKER_FIELDS),
    (tx, clearLink) =>
      tx.session.update({
        where: { id: sessionId },
        data: { ...(patch as Prisma.SessionUpdateInput), ...clearLink },
        select: { id: true, title: true, isPublished: true, startTime: true, endTime: true },
      }),
  );
  await audit(ctx, "MCP_UPDATE_SESSION", "session", sessionId, {
    eventId: existing.eventId,
    patch,
  });
  return updated;
}

// ── Tracks (#1983) ──
// The organizer track modal deliberately leaves the public presentation
// fields alone (#1826); these tools are the API path for them plus `listed`.

const TRACK_TOOL_SELECT = {
  id: true,
  name: true,
  icon: true,
  orderIndex: true,
  listed: true,
  marketingDescription: true,
} as const;

export const TRACK_MARKETING_DESCRIPTION_MAX = 600;
const TRACK_ORDER_INDEX_MAX = 999;
const UPDATE_TRACK_KEYS: ReadonlySet<string> = new Set([
  "trackId",
  "eventId",
  "icon",
  "marketingDescription",
  "orderIndex",
  "listed",
]);

type TrackPatch = {
  icon?: string | null;
  marketingDescription?: string | null;
  orderIndex?: number;
  listed?: boolean;
};

export async function listTracks(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  return prisma.track.findMany({
    where: { eventId: eventId ?? reqStr(params, "eventId") },
    // Same order as the homepage TRACKS loader (loadTracksData).
    orderBy: [{ orderIndex: "asc" }, { name: "asc" }, { id: "asc" }],
    select: TRACK_TOOL_SELECT,
  });
}

function readTrackPatch(params: Record<string, unknown>): TrackPatch {
  const unknown = Object.keys(params).filter((key) => !UPDATE_TRACK_KEYS.has(key));
  if (unknown.length > 0) {
    throw new Error(`Unknown update_track field(s): ${unknown.join(", ")}`);
  }
  const patch: TrackPatch = {};
  if (params.icon !== undefined) {
    if (params.icon !== null && !isTrackIconToken(params.icon)) {
      throw new Error(`icon must be null or one of: ${TRACK_ICON_TOKENS.join(", ")}`);
    }
    patch.icon = params.icon;
  }
  if (params.marketingDescription !== undefined) {
    const value = params.marketingDescription;
    if (value !== null && typeof value !== "string") {
      throw new Error("marketingDescription must be a string or null");
    }
    const trimmed = value === null ? "" : value.trim();
    if (trimmed.length > TRACK_MARKETING_DESCRIPTION_MAX) {
      throw new Error(
        `marketingDescription must be at most ${TRACK_MARKETING_DESCRIPTION_MAX} characters`
      );
    }
    patch.marketingDescription = trimmed.length > 0 ? trimmed : null;
  }
  if (params.orderIndex !== undefined) {
    const value = params.orderIndex;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > TRACK_ORDER_INDEX_MAX
    ) {
      throw new Error(`orderIndex must be an integer from 0 to ${TRACK_ORDER_INDEX_MAX}`);
    }
    patch.orderIndex = value;
  }
  if (params.listed !== undefined) {
    if (typeof params.listed !== "boolean") throw new Error("listed must be a boolean");
    patch.listed = params.listed;
  }
  if (Object.keys(patch).length === 0) throw new Error("No updatable track fields provided");
  return patch;
}

/** Best-effort ISR invalidation: `/` and the track's event page both render TRACKS. */
async function revalidateTrackPages(slug: string): Promise<void> {
  try {
    const { revalidatePath } = await import("next/cache");
    revalidatePath("/");
    revalidatePath(`/events/${slug}`);
  } catch {
    // ISR fallback covers it.
  }
}

export async function updateTrack(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const trackId = reqStr(params, "trackId");
  // Validate the whole input before any read, so bad input never probes rows.
  const patch = readTrackPatch(params);
  const existing = await prisma.track.findUnique({
    where: { id: trackId },
    select: {
      eventId: true,
      event: { select: { slug: true } },
      icon: true,
      marketingDescription: true,
      orderIndex: true,
      listed: true,
    },
  });
  if (!existing) throw new Error("Track not found");
  // eventInScope pins an event-scoped key; the resolved eventId also pins a
  // system-wide key or Clerk human to the event it named.
  if (!eventInScope(ctx, existing.eventId) || (eventId !== null && eventId !== existing.eventId)) {
    throw new Error("Track is outside this API key's event scope");
  }

  const updated = await prisma.track.update({
    where: { id: trackId },
    data: patch,
    select: TRACK_TOOL_SELECT,
  });
  const previous = Object.fromEntries(
    Object.keys(patch).map((key) => [key, existing[key as keyof TrackPatch]])
  );
  await revalidateTrackPages(existing.event.slug);
  await audit(ctx, "MCP_UPDATE_TRACK", "track", trackId, {
    eventId: existing.eventId,
    patch,
    previous,
  });
  return updated;
}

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
