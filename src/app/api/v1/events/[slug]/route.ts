/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createLogger } from "@/lib/logger";
import type { NextRequest } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { validateApiKey, apiResponse, apiError } from "@/lib/api-auth";
import { isNextControlFlowError, parseBody } from "@/lib/api-validation";
import { isSchedulePublished } from "@/lib/schedule-visibility";
import { publicSessionSelect } from "@/lib/public-event-contract";
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';

const log = createLogger("events-slug-route");

const patchEventBodySchema = z.object({
  name: z.unknown().optional(),
  description: z.unknown().optional(),
  startDate: z.unknown().optional(),
  endDate: z.unknown().optional(),
  status: z.unknown().optional(),
  totalCapacity: z.unknown().optional(),
  agentEnabled: z.unknown().optional(),
  agentName: z.unknown().optional(),
  agentContext: z.unknown().optional(),
  venueId: z.unknown().optional(),
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const auth = await validateApiKey(request, "events:read");
    if (auth instanceof Response) return auth;

    const { slug } = await params;
    const event = await prisma.event.findUnique({
      where: { slug },
      select: {
        id: true, name: true, slug: true, description: true,
        startDate: true, endDate: true, status: true, totalCapacity: true,
        eventFormat: true, createdAt: true, scheduleStatus: true,
        venue: { select: {
          id: true, name: true, address: true, city: true, state: true,
          zip: true, country: true, website: true, mapUrl: true,
          parkingInfo: true, accessibilityInfo: true,
        } },
        ticketTypes: {
          select: {
            id: true,
            name: true,
            description: true,
            price: true,
            quantity: true,
            sold: true,
            isScholarship: true,
            isComped: true,
            isVirtual: true,
          },
        },
        tracks: {
          select: {
            id: true,
            name: true,
            description: true,
            color: true,
          },
        },
        sessions: {
          where: { isPublished: true },
          select: publicSessionSelect,
          orderBy: { startTime: "asc" },
        },
        faqItems: {
          where: { isPublished: true },
          select: {
            id: true,
            question: true,
            answer: true,
            category: true,
          },
          orderBy: { displayOrder: "asc" },
        },
      },
    });

    if (!event) {
      return apiError("Event not found", 404);
    }
    if (auth.eventId !== null && auth.eventId !== event.id) {
      return apiError("API key is not authorized for this event", 403);
    }

    const { scheduleStatus, ...publicEvent } = event;
    const response: typeof publicEvent = {
      ...publicEvent,
      sessions: isSchedulePublished(scheduleStatus) ? event.sessions : [],
    };
    return apiResponse(response);
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error("GET /api/v1/events/[slug] error:", error);
    return apiError("Failed to fetch event", 500);
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const auth = await validateApiKey(request, "events:write");
    if (auth instanceof Response) return auth;

    const { slug } = await params;
    const parsed = await parseBody(patchEventBodySchema, request, {
      envelope: "v1",
    });
    if (parsed instanceof Response) return parsed;
    const {
      name,
      description,
      startDate,
      endDate,
      status,
      totalCapacity,
      agentEnabled,
      agentName,
      agentContext,
      venueId,
    } = parsed;

    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });

    if (!event) {
      return apiError("Event not found", 404);
    }
    if (auth.eventId !== null && auth.eventId !== event.id) {
      return apiError("API key is not authorized for this event", 403);
    }

    const updateData: Record<string, unknown> = {};
    if (name !== undefined) updateData.name = name;
    if (description !== undefined) updateData.description = description;
    if (startDate !== undefined) updateData.startDate = new Date(startDate as string | number | Date);
    if (endDate !== undefined) updateData.endDate = new Date(endDate as string | number | Date);
    if (status !== undefined) updateData.status = status;
    if (totalCapacity !== undefined) updateData.totalCapacity = totalCapacity;
    if (agentEnabled !== undefined) updateData.agentEnabled = agentEnabled;
    if (agentName !== undefined) updateData.agentName = agentName;
    if (agentContext !== undefined) updateData.agentContext = agentContext;
    if (venueId !== undefined) updateData.venueId = venueId || null;

    if (Object.keys(updateData).length === 0) {
      return apiError("No fields to update", 400);
    }

    const updated = await prisma.event.update({
      where: { id: event.id },
      data: updateData as Prisma.EventUncheckedUpdateInput,
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        startDate: true,
        endDate: true,
        status: true,
        totalCapacity: true,
        agentEnabled: true,
        agentName: true,
        agentContext: true,
        updatedAt: true,
      },
    });

    invalidatePublicTicketRemainingCounts();

    return apiResponse(updated, { updated: true });
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error("PATCH /api/v1/events/[slug] error:", error);
    if (error instanceof SyntaxError) {
      return apiError("Invalid JSON in request body", 400);
    }
    return apiError("Failed to update event", 500);
  }
}
