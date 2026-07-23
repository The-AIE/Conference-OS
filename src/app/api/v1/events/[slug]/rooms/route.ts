/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import {
  validateApiKey,
  apiResponse,
  apiError,
  paginationParams,
} from "@/lib/api-auth";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const auth = await validateApiKey(request, "rooms:read");
  if (auth instanceof Response) return auth;

  const { page, perPage, skip, sortBy, sortDir } = paginationParams(request);
  const { slug } = await params;

  try {
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true, venueId: true },
    });

    if (!event) {
      return apiError("Event not found", 404);
    }
    if (auth.eventId !== null && auth.eventId !== event.id) {
      return apiError("API key is not authorized for this event", 403);
    }

    if (!event.venueId) {
      return apiResponse([], {
        page,
        perPage,
        total: 0,
        hasMore: false,
      });
    }

    const [rooms, total] = await Promise.all([
      prisma.room.findMany({
        where: { venueId: event.venueId },
        select: {
          id: true,
          name: true,
          capacity: true,
          softCapacity: true,
          roomType: true,
          floor: true,
          building: true,
          avEquipment: true,
          accessibleEntrance: true,
          notes: true,
          isActive: true,
          createdAt: true,
        },
        orderBy: { [sortBy]: sortDir },
        skip,
        take: perPage,
      }),
      prisma.room.count({ where: { venueId: event.venueId } }),
    ]);

    return apiResponse(rooms, {
      page,
      perPage,
      total,
      hasMore: skip + perPage < total,
    });
  } catch (error) {
    console.error("GET /api/v1/events/[slug]/rooms error:", error);
    return apiError("Failed to fetch rooms", 500);
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const auth = await validateApiKey(request, "rooms:write");
  if (auth instanceof Response) return auth;

  const { slug } = await params;

  try {
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true, venueId: true },
    });

    if (!event) {
      return apiError("Event not found", 404);
    }
    if (auth.eventId !== null && auth.eventId !== event.id) {
      return apiError("API key is not authorized for this event", 403);
    }

    if (!event.venueId) {
      return apiError("Event does not have a venue configured", 400);
    }

    const body = await request.json();
    const {
      name,
      capacity,
      softCapacity,
      roomType,
      floor,
      building,
      avEquipment,
      accessibleEntrance,
      notes,
      isActive,
    } = body;

    if (!name || !capacity) {
      return apiError("Missing required fields: name, capacity");
    }

    const room = await prisma.room.create({
      data: {
        venueId: event.venueId,
        name,
        capacity,
        softCapacity: softCapacity || capacity,
        roomType: roomType || "BREAKOUT",
        floor: floor || null,
        building: building || null,
        avEquipment: avEquipment || null,
        accessibleEntrance: accessibleEntrance !== false,
        notes: notes || null,
        isActive: isActive !== false,
      },
      select: {
        id: true,
        name: true,
        capacity: true,
        softCapacity: true,
        roomType: true,
        floor: true,
        building: true,
        avEquipment: true,
        accessibleEntrance: true,
        notes: true,
        isActive: true,
        createdAt: true,
      },
    });

    return apiResponse(room, { created: true });
  } catch (error) {
    console.error("POST /api/v1/events/[slug]/rooms error:", error);
    if (error instanceof SyntaxError) {
      return apiError("Invalid JSON in request body", 400);
    }
    return apiError("Failed to create room", 500);
  }
}
