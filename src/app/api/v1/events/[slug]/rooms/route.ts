/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createLogger } from "@/lib/logger";
import type { NextRequest } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { validateApiKey, apiResponse, apiError } from "@/lib/api-auth";
import {
  isNextControlFlowError,
  parseBody,
  parsePagination,
} from "@/lib/api-validation";
import { requiredTruthy } from "@/lib/schemas";

const createRoomBodySchema = z.object({
  name: requiredTruthy,
  capacity: requiredTruthy,
  softCapacity: z.unknown().optional(),
  roomType: z.unknown().optional(),
  floor: z.unknown().optional(),
  building: z.unknown().optional(),
  avEquipment: z.unknown().optional(),
  accessibleEntrance: z.unknown().optional(),
  notes: z.unknown().optional(),
  isActive: z.unknown().optional(),
});

const log = createLogger("slug-rooms-route");

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const auth = await validateApiKey(request, "rooms:read");
    if (auth instanceof Response) return auth;

    const pagination = parsePagination(request, { envelope: "v1" });
    if (pagination instanceof Response) return pagination;
    const { page, perPage, skip, sortBy, sortDir } = pagination;
    const { slug } = await params;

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
    if (isNextControlFlowError(error)) throw error;
    log.error("GET /api/v1/events/[slug]/rooms error:", error);
    return apiError("Failed to fetch rooms", 500);
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const auth = await validateApiKey(request, "rooms:write");
    if (auth instanceof Response) return auth;

    const { slug } = await params;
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

    const parsed = await parseBody(createRoomBodySchema, request, {
      envelope: "v1",
      message: "Missing required fields: name, capacity",
    });
    if (parsed instanceof Response) return parsed;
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
    } = parsed;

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
      } as Prisma.RoomUncheckedCreateInput,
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
    if (isNextControlFlowError(error)) throw error;
    log.error("POST /api/v1/events/[slug]/rooms error:", error);
    if (error instanceof SyntaxError) {
      return apiError("Invalid JSON in request body", 400);
    }
    return apiError("Failed to create room", 500);
  }
}
