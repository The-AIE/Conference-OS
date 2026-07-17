/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "./db";
import type { Prisma } from "@prisma/client";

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

// ─── MCP Tool Definitions ────────────────────────────────

export const MCP_TOOLS = [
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
  },
];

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
      result: { tools: MCP_TOOLS },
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
