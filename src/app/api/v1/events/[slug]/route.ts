/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { validateApiKey, apiResponse, apiError } from "@/lib/api-auth";
import { isSchedulePublished } from "@/lib/schedule-visibility";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const auth = await validateApiKey(request, "events:read");
  if (auth instanceof Response) return auth;

  try {
    const { slug } = await params;
    const event = await prisma.event.findUnique({
      where: { slug },
      include: {
        venue: true,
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
          select: {
            id: true,
            title: true,
            description: true,
            startTime: true,
            endTime: true,
            speakerName: true,
            sessionType: true,
            room: { select: { id: true, name: true } },
            track: { select: { id: true, name: true } },
          },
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

    return apiResponse({
      ...event,
      sessions: isSchedulePublished(event.scheduleStatus) ? event.sessions : [],
    });
  } catch (error) {
    console.error("GET /api/v1/events/[slug] error:", error);
    return apiError("Failed to fetch event", 500);
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const auth = await validateApiKey(request, "events:write");
  if (auth instanceof Response) return auth;

  try {
    const { slug } = await params;
    const body = await request.json();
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
    } = body;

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
    if (startDate !== undefined) updateData.startDate = new Date(startDate);
    if (endDate !== undefined) updateData.endDate = new Date(endDate);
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
      data: updateData,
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

    return apiResponse(updated, { updated: true });
  } catch (error) {
    console.error("PATCH /api/v1/events/[slug] error:", error);
    if (error instanceof SyntaxError) {
      return apiError("Invalid JSON in request body", 400);
    }
    return apiError("Failed to update event", 500);
  }
}
