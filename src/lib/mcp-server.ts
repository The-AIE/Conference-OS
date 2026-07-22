/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "./db";
import type { Prisma } from "@prisma/client";
import {
  describeMcpAcl,
  isDeniedMcpTool,
  MCP_READ_ONLY_ACL,
  type McpAccessMode,
  type McpPermission,
  type McpToolAcl,
} from "./mcp-acl";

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

// ─── MCP Tool Definitions (single source of truth) ───────

export interface McpInputSchema {
  type: "object";
  properties: Record<string, { type: string; description?: string }>;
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

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "get_event_info",
    description: "Returns event details including name, dates, venue, format, and status",
    inputSchema: {
      type: "object" as const,
      properties: {
        eventId: { type: "string", description: "The event ID" },
      },
      required: ["eventId"],
    },
    behaviorSummary:
      "Returns the event record: id, name, slug, description, start/end dates, status, format, capacity, website, and social handles. Errors if the event is missing.",
    acl: MCP_READ_ONLY_ACL,
  },
  {
    name: "list_sessions",
    description: "Returns the event schedule with sessions, times, speakers, and rooms",
    inputSchema: {
      type: "object" as const,
      properties: {
        eventId: { type: "string", description: "The event ID" },
        trackId: { type: "string", description: "Optional track ID to filter by" },
        date: { type: "string", description: "Optional ISO date to filter by day" },
      },
      required: ["eventId"],
    },
    behaviorSummary:
      "Lists published sessions for the event (title, description, speaker, times, type, room, track). Optional trackId and ISO date filters narrow the set. Ordered by start time.",
    acl: MCP_READ_ONLY_ACL,
  },
  {
    name: "list_speakers",
    description: "Returns speaker information from confirmed CFP submissions and sessions",
    inputSchema: {
      type: "object" as const,
      properties: {
        eventId: { type: "string", description: "The event ID" },
      },
      required: ["eventId"],
    },
    behaviorSummary:
      "Derives a deduplicated speaker list from published sessions with a speaker name: bio, photo, social links, and the sessions each person is on.",
    acl: MCP_READ_ONLY_ACL,
  },
  {
    name: "get_registration_status",
    description: "Check registration status by email address",
    inputSchema: {
      type: "object" as const,
      properties: {
        eventId: { type: "string", description: "The event ID" },
        email: { type: "string", description: "Registrant email address" },
      },
      required: ["eventId", "email"],
    },
    behaviorSummary:
      "Looks up one registration by eventId + email. Returns registered:false when none match; otherwise status, name, ticket type, check-in flag, and registeredAt. Narrow PII — one email at a time.",
    acl: MCP_READ_ONLY_ACL,
  },
  {
    name: "search_faq",
    description: "Search FAQ items by keyword",
    inputSchema: {
      type: "object" as const,
      properties: {
        eventId: { type: "string", description: "The event ID" },
        query: { type: "string", description: "Search term" },
      },
      required: ["eventId"],
    },
    behaviorSummary:
      "Returns published FAQ items for the event (question, answer, category). When query is provided, filters case-insensitively on question and answer. Ordered by displayOrder.",
    acl: MCP_READ_ONLY_ACL,
  },
  {
    name: "get_venue_info",
    description: "Returns venue details including address, rooms, wifi, parking, and accessibility",
    inputSchema: {
      type: "object" as const,
      properties: {
        eventId: { type: "string", description: "The event ID" },
      },
      required: ["eventId"],
    },
    behaviorSummary:
      "Returns the event's venue: address, map, parking, accessibility, wifi, emergency contact, floor plan, and active rooms. Errors if no venue is configured.",
    acl: MCP_READ_ONLY_ACL,
  },
  {
    name: "list_sponsors",
    description: "Returns sponsor list with tier information",
    inputSchema: {
      type: "object" as const,
      properties: {
        eventId: { type: "string", description: "The event ID" },
      },
      required: ["eventId"],
    },
    behaviorSummary:
      "Lists event sponsors ordered by tier display order: company name, website, logo, description, and tier name.",
    acl: MCP_READ_ONLY_ACL,
  },
] as const;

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

// ─── Capability reference (docs + agent manifest) ────────

export interface McpCapability {
  name: string;
  description: string;
  inputSchema: McpInputSchema;
  /** Output/behavior summary for operators and agents. */
  behaviorSummary: string;
  access: McpAccessMode;
  requiredPermission: McpPermission;
  /** Planned minimum role (documented; enforcement lands with B17). */
  minRole: McpToolAcl["minRole"];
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
      aclSummary: describeMcpAcl(tool.acl),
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
    version: "1.0.0",
    endpoint: "/api/mcp",
    auth: {
      type: "bearer",
      requiredScope: "mcp" as const,
      notes:
        "Authenticate with Authorization: Bearer <api-key>. Keys may be event-scoped; when set, eventId is forced to the key's event.",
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

// ─── Tool Handlers ───────────────────────────────────────

async function getEventInfo(params: Record<string, unknown>) {
  const event = await prisma.event.findUnique({
    where: { id: params.eventId as string },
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

async function listSessions(params: Record<string, unknown>) {
  const where: Record<string, unknown> = {
    eventId: params.eventId as string,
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

async function listSpeakers(params: Record<string, unknown>) {
  const sessions = await prisma.session.findMany({
    where: {
      eventId: params.eventId as string,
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

  // Deduplicate by speaker name
  const speakerMap = new Map<string, {
    name: string;
    bio: string | null;
    photo: string | null;
    xHandle: string | null;
    linkedin: string | null;
    sessions: { title: string; type: string }[];
  }>();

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

async function getRegistrationStatus(params: Record<string, unknown>) {
  const reg = await prisma.registration.findFirst({
    where: {
      eventId: params.eventId as string,
      email: params.email as string,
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

async function searchFaq(params: Record<string, unknown>) {
  const query = (params.query as string) || "";
  const items = await prisma.faqItem.findMany({
    where: {
      eventId: params.eventId as string,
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

async function getVenueInfo(params: Record<string, unknown>) {
  const event = await prisma.event.findUnique({
    where: { id: params.eventId as string },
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

async function listSponsors(params: Record<string, unknown>) {
  const sponsors = await prisma.eventSponsor.findMany({
    where: { eventId: params.eventId as string },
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

// ─── Tool Router ─────────────────────────────────────────

const toolHandlers: Record<string, (params: Record<string, unknown>) => Promise<unknown>> = {
  get_event_info: getEventInfo,
  list_sessions: listSessions,
  list_speakers: listSpeakers,
  get_registration_status: getRegistrationStatus,
  search_faq: searchFaq,
  get_venue_info: getVenueInfo,
  list_sponsors: listSponsors,
};

export async function handleMcpRequest(
  request: JsonRpcRequest,
  eventId: string | null,
  actorId: string
): Promise<JsonRpcResponse> {
  const { method, params, id } = request;

  // Handle MCP protocol methods
  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { tools: toProtocolTools() },
    };
  }

  if (method === "tools/call") {
    const toolName = (params?.name as string) || "";
    const toolParams = (params?.arguments as Record<string, unknown>) || {};

    const handler = toolHandlers[toolName];
    if (!handler) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      };
    }

    // If key is scoped to an event, enforce it
    if (eventId && toolParams.eventId && toolParams.eventId !== eventId) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "Event ID does not match API key scope" },
      };
    }
    if (eventId && !toolParams.eventId) {
      toolParams.eventId = eventId;
    }

    try {
      const result = await handler(toolParams);

      // Audit log
      await prisma.auditLog.create({
        data: {
          actorType: "API_KEY",
          actorId,
          action: "MCP_TOOL_CALL",
          entityType: "mcp_tool",
          entityId: toolName,
          diff: {
            params: toolParams,
            eventId: (toolParams.eventId as string) || null,
          } as Prisma.InputJsonValue,
        },
      });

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
