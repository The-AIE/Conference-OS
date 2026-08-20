/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "./db";
import type { Prisma } from "@prisma/client";
import {
  aclForTool,
  authorizeToolCall,
  describeMcpAcl,
  eventInScope,
  isContentOnlyPrincipal,
  isDeniedMcpTool,
  mcpAuditActor,
  MCP_READ_ONLY_ACL,
  principalHasScopes,
  roleCanReach,
  type McpAccessMode,
  type McpAuthContext,
  type McpPermission,
  type McpToolAcl,
  type McpToolTier,
} from "./mcp-acl";
import { notifyCfpStatusChange } from "./cfp-comms";
import { mintApiKey } from "./api-keys";
import { buildSegmentRegistrationWhere } from "./segments";
import { MCP_CRM_TOOLS } from "./mcp-crm";
import { MCP_EXPENSE_TOOLS } from "./mcp-expenses";
import { MCP_KARMA_TOOLS } from "./mcp-karma";
import { MCP_DESIGN_TOOLS } from "./mcp-design";

// ─── JSON-RPC Types ──────────────────────────────────────

interface JsonRpcRequest {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
  id: string | number;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

// ─── Enum allowlists (mirror prisma/schema.prisma) ───────

const CFP_STATUSES = [
  "SUBMITTED",
  "UNDER_REVIEW",
  "ACCEPTED",
  "DECLINED",
  "WAITLISTED",
  "WITHDRAWN",
  "CONFIRMED",
  "NO_SHOW",
] as const;

const EVENT_STATUSES = ["DRAFT", "COMING_SOON", "PUBLISHED", "CANCELLED", "COMPLETED"] as const;

const SESSION_TYPES = [
  "TALK",
  "KEYNOTE",
  "WORKSHOP",
  "PANEL",
  "BREAK",
  "LUNCH",
  "NETWORKING",
  "LIGHTNING",
] as const;

// ─── Tool descriptor (protocol + ACL + handler) ──────────

export interface McpInputSchema {
  type: "object";
  properties: Record<string, { type: string; description?: string; items?: { type: string } }>;
  required?: string[];
}

/**
 * Full registry entry: protocol fields (name, description, inputSchema) plus
 * docs/ACL metadata used by listMcpCapabilities. tools/list strips extras.
 */
export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: McpInputSchema;
  /** What the tool returns / how it behaves — for humans and agents. */
  behaviorSummary: string;
  /** Access control attached at the registry (not a parallel list). */
  acl: McpToolAcl;
}

type ToolHandler = (
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  /** Effective eventId resolved by the ACL for eventId-addressed tools. */
  eventId: string | null
) => Promise<unknown>;

interface ToolDescriptor {
  def: McpToolDefinition;
  /** Minimum capability tier required to call this tool. */
  tier: McpToolTier;
  /** Whether the tool mutates state (affects audit-log action naming). */
  write: boolean;
  /**
   * Extra ApiKey scopes required beyond role tier (e.g. expenses:write).
   * Enforced at tools/call via principalHasScopes — fail closed.
   */
  requiredScopes?: readonly string[];
  handler: ToolHandler;
}

// ─── Small helpers ───────────────────────────────────────

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}
function reqStr(params: Record<string, unknown>, key: string): string {
  const v = params[key];
  if (typeof v !== "string" || !v) throw new Error(`Missing required parameter: ${key}`);
  return v;
}
function optDate(v: unknown): Date | undefined {
  if (typeof v !== "string") return undefined;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error("Invalid date value");
  return d;
}

/** Build a Prisma update payload from an allowlist. */
function buildPatch(
  params: Record<string, unknown>,
  fields: Record<string, (v: unknown) => unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, coerce] of Object.entries(fields)) {
    if (key in params && params[key] !== undefined && params[key] !== null) {
      const val = coerce(params[key]);
      if (val !== undefined) out[key] = val;
    }
  }
  return out;
}

async function audit(
  ctx: McpAuthContext,
  action: string,
  entityType: string,
  entityId: string,
  diff: Record<string, unknown>
) {
  const actor = mcpAuditActor(ctx);
  await prisma.auditLog.create({
    data: {
      actorType: actor.actorType,
      actorId: actor.actorId,
      action,
      entityType,
      entityId,
      diff: {
        ...diff,
        principalType: ctx.principalType ?? "API_KEY",
      } as Prisma.InputJsonValue,
    },
  });
}

function makeDef(
  name: string,
  description: string,
  inputSchema: McpInputSchema,
  behaviorSummary: string,
  tier: McpToolTier,
  write: boolean,
  requiredScopes?: readonly string[]
): McpToolDefinition {
  return {
    name,
    description,
    inputSchema,
    behaviorSummary,
    acl: aclForTool(tier, write, requiredScopes),
  };
}

/** Max registration rows returned in evaluate_saved_segment sample (PII bound). */
const MAX_SEGMENT_SAMPLE = 50;

/** Clamp requested sample size to [0, MAX_SEGMENT_SAMPLE]; default = max. */
function clampSegmentSampleSize(requested: unknown): number {
  if (requested === undefined || requested === null) return MAX_SEGMENT_SAMPLE;
  const n =
    typeof requested === "number"
      ? requested
      : typeof requested === "string"
        ? Number(requested)
        : NaN;
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(MAX_SEGMENT_SAMPLE, Math.floor(n));
}

// ═════════════════════════════════════════════════════════
//  READ TOOLS  (tier: read — available to every key)
// ═════════════════════════════════════════════════════════

async function getEventInfo(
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

async function listSessions(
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

async function listSpeakers(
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

async function getRegistrationStatus(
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

async function searchFaq(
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

async function getVenueInfo(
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

async function listSponsors(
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
async function listSavedSegments(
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
async function evaluateSavedSegment(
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

async function updateSpeaker(params: Record<string, unknown>, ctx: McpAuthContext) {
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

  const updated = await prisma.session.update({
    where: { id: sessionId },
    data: patch as Prisma.SessionUpdateInput,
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
  });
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

async function listCfpSubmissions(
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

async function setCfpStatus(params: Record<string, unknown>, ctx: McpAuthContext) {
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
      event: { select: { name: true } },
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
        email: existing.email,
        firstName: existing.firstName,
        lastName: existing.lastName,
        talkTitle: existing.talkTitle,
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

async function updateEvent(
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
  if (Object.keys(patch).length === 0) throw new Error("No updatable event fields provided");

  const updated = await prisma.event.update({
    where: { id: evId },
    data: patch as Prisma.EventUpdateInput,
    select: { id: true, name: true, slug: true, status: true, updatedAt: true },
  });
  await audit(ctx, "MCP_UPDATE_EVENT", "event", evId, { eventId: evId, patch });
  return updated;
}

async function createSession(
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
      trackId: str(params.trackId),
      roomId: str(params.roomId),
      isPublished: typeof params.isPublished === "boolean" ? params.isPublished : false,
    },
    select: { id: true, title: true, startTime: true, endTime: true, isPublished: true },
  });
  await audit(ctx, "MCP_CREATE_SESSION", "session", created.id, { eventId: evId, title });
  return created;
}

async function updateSession(params: Record<string, unknown>, ctx: McpAuthContext) {
  const sessionId = reqStr(params, "sessionId");
  const existing = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { eventId: true },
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

  const updated = await prisma.session.update({
    where: { id: sessionId },
    data: patch as Prisma.SessionUpdateInput,
    select: { id: true, title: true, isPublished: true, startTime: true, endTime: true },
  });
  await audit(ctx, "MCP_UPDATE_SESSION", "session", sessionId, {
    eventId: existing.eventId,
    patch,
  });
  return updated;
}

async function upsertFaq(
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

async function listAllEvents() {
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

async function createEvent(params: Record<string, unknown>, ctx: McpAuthContext) {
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

async function createApiKeyTool(params: Record<string, unknown>, ctx: McpAuthContext) {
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

const REGISTRY: ToolDescriptor[] = [
  // ── read ──
  {
    tier: "read",
    write: false,
    handler: getEventInfo,
    def: makeDef(
      "get_event_info",
      "Returns event details including name, dates, venue, format, and status",
      {
        type: "object",
        properties: { eventId: { type: "string", description: "The event ID" } },
        required: ["eventId"],
      },
      "Returns the event record: id, name, slug, description, start/end dates, status, format, capacity, website, and social handles. Errors if the event is missing.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: listSessions,
    def: makeDef(
      "list_sessions",
      "Returns the event schedule with sessions, times, speakers, and rooms",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
          trackId: { type: "string", description: "Optional track ID to filter by" },
          date: { type: "string", description: "Optional ISO date to filter by day" },
        },
        required: ["eventId"],
      },
      "Lists published sessions for the event (title, description, speaker, times, type, room, track). Optional trackId and ISO date filters narrow the set. Ordered by start time.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: listSpeakers,
    def: makeDef(
      "list_speakers",
      "Returns speaker information from confirmed CFP submissions and sessions",
      {
        type: "object",
        properties: { eventId: { type: "string", description: "The event ID" } },
        required: ["eventId"],
      },
      "Derives a deduplicated speaker list from published sessions with a speaker name: bio, photo, social links, and the sessions each person is on.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: getRegistrationStatus,
    def: makeDef(
      "get_registration_status",
      "Check if an email is registered for an event and their status",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
          email: { type: "string", description: "Attendee email address" },
        },
        required: ["eventId", "email"],
      },
      "Looks up a registration by event + email. Returns registered=false or status, name, ticket type, check-in, and registeredAt.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: searchFaq,
    def: makeDef(
      "search_faq",
      "Search event FAQ items by keyword",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
          query: { type: "string", description: "Search query" },
        },
        required: ["eventId"],
      },
      "Returns published FAQ items matching the query (question/answer contains, case-insensitive). Empty query returns all published FAQs for the event.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: getVenueInfo,
    def: makeDef(
      "get_venue_info",
      "Returns venue details including address, rooms, and logistics",
      {
        type: "object",
        properties: { eventId: { type: "string", description: "The event ID" } },
        required: ["eventId"],
      },
      "Returns the event venue: address, map, parking, accessibility, wifi, emergency contact, floor plan, and active rooms.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: listSponsors,
    def: makeDef(
      "list_sponsors",
      "Returns event sponsors ordered by tier",
      {
        type: "object",
        properties: { eventId: { type: "string", description: "The event ID" } },
        required: ["eventId"],
      },
      "Lists event sponsors ordered by tier display order: company name, website, logo, description, and tier name.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: listSavedSegments,
    def: makeDef(
      "list_saved_segments",
      "List SavedSegment definitions for an event (id, name, updatedAt)",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
        },
        required: ["eventId"],
      },
      "Returns organizer-defined SavedSegments for the event: id, name, updatedAt (no full filter dump). Read-only; event-scoped API keys cannot list other events' segments.",
      "read",
      false
    ),
  },
  {
    tier: "read",
    write: false,
    handler: evaluateSavedSegment,
    def: makeDef(
      "evaluate_saved_segment",
      "Count (and optionally sample) registrations matching a SavedSegment or an inline dry-run definition",
      {
        type: "object",
        properties: {
          eventId: {
            type: "string",
            description:
              "Event ID (required for inline definition; optional when segmentId is provided)",
          },
          segmentId: {
            type: "string",
            description: "SavedSegment id to evaluate",
          },
          definition: {
            type: "object",
            description:
              "Optional inline filter tree for dry-run (same shape as SavedSegment.definition). Requires eventId.",
          },
          sampleSize: {
            type: "number",
            description: `Bounded sample of matching registration id/email (0–${MAX_SEGMENT_SAMPLE}; default ${MAX_SEGMENT_SAMPLE})`,
          },
        },
      },
      "Evaluates a segment via compileSegmentFilter / buildSegmentRegistrationWhere only (no parallel query language). Returns match count always, plus a bounded sample (≤50) of {id, email}. Accepts segmentId or inline definition+eventId. Event-scoped keys cannot evaluate other events' segments.",
      "read",
      false
    ),
  },

  // ── speaker admin ──
  {
    tier: "speaker",
    write: true,
    handler: updateSpeaker,
    def: makeDef(
      "update_speaker",
      "Update speaker fields on a session (name, title, company, bio, photo, socials). Requires Speaker Administrator.",
      {
        type: "object",
        properties: {
          sessionId: { type: "string", description: "The session ID whose speaker fields to update" },
          speakerName: { type: "string" },
          speakerTitle: { type: "string" },
          speakerCompany: { type: "string" },
          speakerBio: { type: "string" },
          speakerPhoto: { type: "string", description: "Photo URL" },
          speakerXHandle: { type: "string" },
          speakerLinkedin: { type: "string" },
        },
        required: ["sessionId"],
      },
      "Patches speaker fields on an existing session. Enforces event scope of the API key. Audits before/after.",
      "speaker",
      true
    ),
  },
  {
    tier: "speaker",
    write: false,
    handler: listCfpSubmissions,
    def: makeDef(
      "list_cfp_submissions",
      "List CFP (call-for-papers) submissions for an event, optionally filtered by status. Requires Speaker Administrator.",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
          status: {
            type: "string",
            description: `Optional: ${CFP_STATUSES.join(", ")}`,
          },
        },
      },
      "Lists CFP submissions for an event with optional status filter. Includes submitter identity and talk metadata.",
      "speaker",
      false
    ),
  },
  {
    tier: "speaker",
    write: true,
    handler: setCfpStatus,
    def: makeDef(
      "set_cfp_status",
      "Set the status of a CFP submission (e.g. ACCEPTED, DECLINED, WAITLISTED). For those three, the speaker is emailed automatically unless notify=false. Requires Speaker Administrator.",
      {
        type: "object",
        properties: {
          submissionId: { type: "string", description: "The CFP submission ID" },
          status: { type: "string", description: CFP_STATUSES.join(", ") },
          notify: {
            type: "boolean",
            description: "Send the speaker email for ACCEPTED/DECLINED/WAITLISTED. Default true.",
          },
        },
        required: ["submissionId", "status"],
      },
      "Updates CFP status with event-scope enforcement. Optionally emails the speaker via notifyCfpStatusChange for accept/decline/waitlist.",
      "speaker",
      true
    ),
  },

  // ── event admin ──
  {
    tier: "event",
    write: true,
    handler: updateEvent,
    def: makeDef(
      "update_event",
      "Update event settings (name, description, status, CFP/ticket/scholarship toggles, agent, socials). Requires Event Administrator.",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "The event ID" },
          name: { type: "string" },
          description: { type: "string" },
          status: { type: "string", description: EVENT_STATUSES.join(", ") },
          timezone: { type: "string" },
          websiteUrl: { type: "string" },
          supportEmail: { type: "string" },
          hashtag: { type: "string" },
          xHandle: { type: "string" },
          linkedinUrl: { type: "string" },
          cfpOpen: { type: "boolean" },
          cfpCloseDate: { type: "string", description: "ISO date" },
          scholarshipOpen: { type: "boolean" },
          ticketSaleOpen: { type: "boolean" },
          agentEnabled: { type: "boolean" },
          agentName: { type: "string" },
          agentGreeting: { type: "string" },
          totalCapacity: { type: "number" },
        },
      },
      "Allowlisted patch of event settings. Audits the patch. Requires event_admin or higher.",
      "event",
      true
    ),
  },
  {
    tier: "event",
    write: true,
    handler: createSession,
    def: makeDef(
      "create_session",
      "Create a new schedule session for an event. Requires Event Administrator.",
      {
        type: "object",
        properties: {
          eventId: { type: "string" },
          title: { type: "string" },
          startTime: { type: "string", description: "ISO datetime" },
          endTime: { type: "string", description: "ISO datetime" },
          description: { type: "string" },
          sessionType: { type: "string", description: SESSION_TYPES.join(", ") },
          speakerName: { type: "string" },
          speakerTitle: { type: "string" },
          speakerCompany: { type: "string" },
          speakerBio: { type: "string" },
          trackId: { type: "string" },
          roomId: { type: "string" },
          isPublished: { type: "boolean" },
        },
        required: ["title", "startTime", "endTime"],
      },
      "Creates a session (draft by default). Audits create. Requires event_admin or higher.",
      "event",
      true
    ),
  },
  {
    tier: "event",
    write: true,
    handler: updateSession,
    def: makeDef(
      "update_session",
      "Update or publish an existing session (schedule, room, track, publish state, speaker fields). Requires Event Administrator.",
      {
        type: "object",
        properties: {
          sessionId: { type: "string" },
          title: { type: "string" },
          description: { type: "string" },
          startTime: { type: "string" },
          endTime: { type: "string" },
          isPublished: { type: "boolean" },
          sessionType: { type: "string", description: SESSION_TYPES.join(", ") },
          trackId: { type: "string" },
          roomId: { type: "string" },
          slidesUrl: { type: "string" },
          recordingUrl: { type: "string" },
          speakerName: { type: "string" },
          speakerTitle: { type: "string" },
          speakerCompany: { type: "string" },
          speakerBio: { type: "string" },
          speakerPhoto: { type: "string" },
          speakerXHandle: { type: "string" },
          speakerLinkedin: { type: "string" },
        },
        required: ["sessionId"],
      },
      "Allowlisted patch of session fields with event-scope check. Audits the patch.",
      "event",
      true
    ),
  },
  {
    tier: "event",
    write: true,
    handler: upsertFaq,
    def: makeDef(
      "upsert_faq",
      "Create a new FAQ item, or update an existing one when 'id' is provided. Requires Event Administrator.",
      {
        type: "object",
        properties: {
          eventId: { type: "string" },
          id: { type: "string", description: "Provide to update an existing FAQ item" },
          question: { type: "string" },
          answer: { type: "string" },
          category: { type: "string" },
          isPublished: { type: "boolean" },
          displayOrder: { type: "number" },
        },
      },
      "Creates or updates a FAQ item. Update path enforces event scope on the existing row.",
      "event",
      true
    ),
  },

  // ── conference-os admin (system) ──
  {
    tier: "system",
    write: false,
    handler: listAllEvents,
    def: makeDef(
      "list_all_events",
      "List every event in the system with status and dates. Requires Conference OS Administrator.",
      { type: "object", properties: {} },
      "Returns all events (id, name, slug, status, start/end). Cross-event; cos_admin only.",
      "system",
      false
    ),
  },
  {
    tier: "system",
    write: true,
    handler: createEvent,
    def: makeDef(
      "create_event",
      "Create a new conference/event. Requires Conference OS Administrator.",
      {
        type: "object",
        properties: {
          name: { type: "string" },
          slug: { type: "string", description: "Optional; derived from name if omitted" },
          description: { type: "string" },
          startDate: { type: "string", description: "ISO date" },
          endDate: { type: "string", description: "ISO date" },
          timezone: { type: "string" },
          status: { type: "string", description: EVENT_STATUSES.join(", ") },
        },
        required: ["name", "startDate", "endDate"],
      },
      "Creates an Event row. Slug is slugified from name when omitted. Audits create.",
      "system",
      true
    ),
  },
  {
    tier: "system",
    write: true,
    handler: createApiKeyTool,
    def: makeDef(
      "create_api_key",
      "Mint a new role-scoped API key (returns the token once). Requires Conference OS Administrator.",
      {
        type: "object",
        properties: {
          name: { type: "string", description: "Human label for the key" },
          mcpRole: {
            type: "string",
            description: "speaker_admin | event_admin | cos_admin",
          },
          eventId: {
            type: "string",
            description: "Required for speaker_admin/event_admin; omit for a system-wide cos_admin key",
          },
          scopes: {
            type: "array",
            items: { type: "string" },
            description: "Optional REST scope override; defaults to the role bundle",
          },
          expiresInDays: { type: "number", description: "Optional expiry in days" },
        },
        required: ["name", "mcpRole"],
      },
      "Mints an ApiKey with mcpRole + scopes. Token returned once. speaker/event roles require eventId.",
      "system",
      true
    ),
  },

  // ── CRM (#880) — thin wrappers over src/lib/crm/local.ts ──
  ...MCP_CRM_TOOLS.map((t) => ({
    tier: t.tier,
    write: t.write,
    handler: t.handler,
    def: makeDef(
      t.name,
      t.description,
      t.inputSchema,
      t.behaviorSummary,
      t.tier,
      t.write
    ),
  })),

  // ── Expenses / budget (#1188) — agents populate event P&L ──
  ...MCP_EXPENSE_TOOLS.map((t) => ({
    tier: t.tier,
    write: t.write,
    requiredScopes: t.requiredScopes,
    handler: t.handler,
    def: makeDef(
      t.name,
      t.description,
      t.inputSchema,
      t.behaviorSummary,
      t.tier,
      t.write,
      t.requiredScopes
    ),
  })),

  // ── Karma catalog (#1066) — agent-fulfillable community actions ──
  ...MCP_KARMA_TOOLS.map((t) => ({
    tier: t.tier,
    write: t.write,
    handler: t.handler,
    def: makeDef(
      t.name,
      t.description,
      t.inputSchema,
      t.behaviorSummary,
      t.tier,
      t.write
    ),
  })),

  // ── Tenant design contract (#1152) — read-only resolved identity ──
  ...MCP_DESIGN_TOOLS.map((t) => ({
    tier: t.tier,
    write: t.write,
    handler: t.handler,
    def: makeDef(
      t.name,
      t.description,
      t.inputSchema,
      t.behaviorSummary,
      t.tier,
      t.write
    ),
  })),
];

const BY_NAME = new Map(REGISTRY.map((t) => [t.def.name, t]));

/** Full set of tool definitions (all tiers) — single source of truth for docs. */
export const MCP_TOOLS: readonly McpToolDefinition[] = REGISTRY.map((t) => t.def);

/** Only the tools a given role is permitted to see/call. */
export function toolsForRole(role: McpAuthContext["role"]): McpToolDefinition[] {
  return REGISTRY.filter(
    (t) => !isDeniedMcpTool(t.def.name) && roleCanReach(role, t.tier)
  ).map((t) => t.def);
}

// ─── Capability reference (docs + agent manifest) ────────

export interface McpCapability {
  name: string;
  description: string;
  inputSchema: McpInputSchema;
  /** Output/behavior summary for operators and agents. */
  behaviorSummary: string;
  access: McpAccessMode;
  requiredPermission: McpPermission;
  /** Minimum role (enforced on tools/call via authorizeToolCall). */
  minRole: McpToolAcl["minRole"];
  /** Extra scopes (e.g. expenses:write) enforced at tools/call. */
  requiredScopes?: readonly string[];
  /** Single-line ACL summary suitable for UI. */
  aclSummary: string;
}

/**
 * Lists every MCP tool from the live registry with ACL and behavior metadata.
 * Single source of truth: derived from MCP_TOOLS, not a parallel hand list.
 */
export function listMcpCapabilities(
  tools: readonly McpToolDefinition[] = MCP_TOOLS
): McpCapability[] {
  return tools
    .filter((tool) => !isDeniedMcpTool(tool.name))
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      behaviorSummary: tool.behaviorSummary,
      access: tool.acl.access,
      requiredPermission: tool.acl.requiredPermission,
      minRole: tool.acl.minRole,
      ...(tool.acl.requiredScopes && tool.acl.requiredScopes.length > 0
        ? { requiredScopes: tool.acl.requiredScopes }
        : {}),
      aclSummary: describeMcpAcl(tool.acl),
    }));
}

/** Protocol-shaped tool list for MCP tools/list (no docs/ACL extras). */
export function toProtocolTools(
  tools: readonly McpToolDefinition[] = MCP_TOOLS
): Array<{ name: string; description: string; inputSchema: McpInputSchema }> {
  return tools
    .filter((tool) => !isDeniedMcpTool(tool.name))
    .map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    }));
}

/** Capabilities grouped for UI (read tools first, then write). */
export function groupMcpCapabilitiesByAccess(
  capabilities: McpCapability[] = listMcpCapabilities()
): { read: McpCapability[]; write: McpCapability[] } {
  const read: McpCapability[] = [];
  const write: McpCapability[] = [];
  for (const cap of capabilities) {
    if (cap.access === "write") write.push(cap);
    else read.push(cap);
  }
  return { read, write };
}

/** Machine-readable capability manifest for agents. */
export function getMcpCapabilityManifest() {
  const tools = listMcpCapabilities();
  const grouped = groupMcpCapabilitiesByAccess(tools);
  return {
    name: "Conference OS MCP Server",
    version: "2.1.0",
    endpoint: "/api/mcp",
    auth: {
      type: "bearer",
      requiredScope: "mcp" as const,
      modes: ["api_key", "clerk_oauth"] as const,
      notes:
        "Dual auth: (1) Authorization: Bearer cos_<api-key> with mcp scope; ApiKey.mcpRole filters tools; event-scoped keys force eventId. " +
        "(2) Clerk session cookie or Bearer Clerk JWT for humans with publicMetadata.mcpAdmin=true — content-only event_admin tools, attributed as HUMAN in AuditLog. " +
        "Denylist blocks shell/file/deploy/secret/schema/billing/role tools.",
    },
    accessModes: {
      read: grouped.read.length,
      write: grouped.write.length,
    },
    tools,
    generatedFrom: "MCP_TOOLS registry in src/lib/mcp-server.ts",
  };
}

// ─── Request Validation ──────────────────────────────────

export function validateJsonRpc(body: unknown): JsonRpcRequest | { error: JsonRpcResponse } {
  if (!body || typeof body !== "object") {
    return {
      error: {
        jsonrpc: "2.0",
        id: 0,
        error: { code: -32700, message: "Parse error" },
      },
    };
  }

  const req = body as Record<string, unknown>;

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string" || !req.id) {
    return {
      error: {
        jsonrpc: "2.0",
        id: (req.id as string | number) ?? 0,
        error: { code: -32600, message: "Invalid Request" },
      },
    };
  }

  return req as unknown as JsonRpcRequest;
}

// ─── Router ──────────────────────────────────────────────

export async function handleMcpRequest(
  request: JsonRpcRequest,
  ctx: McpAuthContext
): Promise<JsonRpcResponse> {
  const { method, params, id } = request;

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "Conference OS MCP Server", version: "2.0.0" },
      },
    };
  }

  if (method === "tools/list") {
    // Only advertise tools this key's role can actually call.
    return {
      jsonrpc: "2.0",
      id,
      result: { tools: toProtocolTools(toolsForRole(ctx.role)) },
    };
  }

  if (method === "tools/call") {
    const toolName = str(params?.name) || "";
    const toolParams = (params?.arguments as Record<string, unknown>) || {};

    if (isDeniedMcpTool(toolName)) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      };
    }

    const tool = BY_NAME.get(toolName);
    if (!tool) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      };
    }

    // Content-only Clerk principals never reach system-tier tools (#59).
    if (isContentOnlyPrincipal(ctx) && tool.tier === "system") {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32003,
          message:
            "This tool is not available on the Clerk/OAuth MCP path (content administration only).",
        },
      };
    }

    // ── ACL: role tier + event scoping ──
    const targetEventId = str(toolParams.eventId) ?? null;
    const authz = authorizeToolCall(tool.tier, ctx, targetEventId);
    if (!authz.ok) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: authz.code, message: authz.message },
      };
    }

    // ── ACL: additional scopes (e.g. expenses:write for budget tools) ──
    // Fail closed: missing scopes deny the call even when role tier is high.
    if (!principalHasScopes(ctx, tool.requiredScopes)) {
      const need = (tool.requiredScopes ?? []).join(", ");
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32003,
          message: `This tool requires the ${need} scope in addition to role authorization.`,
        },
      };
    }

    try {
      const result = await tool.handler(toolParams, ctx, authz.eventId);

      // Read calls are audited lightly; writes carry their own detailed audit
      // rows inside each handler.
      if (!tool.write) {
        await audit(ctx, "MCP_TOOL_CALL", "mcp_tool", toolName, {
          eventId: authz.eventId,
          params: toolParams,
        });
      }

      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : "Internal error";
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

// Re-export for callers that still import the default ACL shape.
export { MCP_READ_ONLY_ACL };
