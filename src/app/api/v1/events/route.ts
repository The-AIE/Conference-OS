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

export async function GET(request: NextRequest) {
  const auth = await validateApiKey(request, "events:read");
  if (auth instanceof Response) return auth;

  const { page, perPage, skip, sortBy, sortDir } = paginationParams(request);
  const url = new URL(request.url);
  const search = url.searchParams.get("search");

  try {
    const searchWhere = search
      ? {
          OR: [
            { name: { contains: search, mode: "insensitive" as const } },
            { slug: { contains: search, mode: "insensitive" as const } },
          ],
        }
      : {};
    // Event-scoped keys must never see the full event list — restrict to the
    // one event they're bound to.
    const where =
      auth.eventId !== null ? { ...searchWhere, id: auth.eventId } : searchWhere;

    const [events, total] = await Promise.all([
      prisma.event.findMany({
        where,
        select: {
          id: true,
          name: true,
          slug: true,
          description: true,
          startDate: true,
          endDate: true,
          status: true,
          totalCapacity: true,
          eventFormat: true,
          createdAt: true,
        },
        orderBy: { [sortBy]: sortDir },
        skip,
        take: perPage,
      }),
      prisma.event.count({ where }),
    ]);

    return apiResponse(events, {
      page,
      perPage,
      total,
      hasMore: skip + perPage < total,
    });
  } catch (error) {
    console.error("GET /api/v1/events error:", error);
    return apiError("Failed to fetch events", 500);
  }
}

export async function POST(request: NextRequest) {
  const auth = await validateApiKey(request, "events:write");
  if (auth instanceof Response) return auth;

  // Creating a new event is an account-level action; a key scoped to one
  // event must not be able to mint another.
  if (auth.eventId !== null) {
    return apiError("API key is not authorized to create events", 403);
  }

  try {
    const body = await request.json();
    const { name, slug, description, startDate, endDate } = body;

    if (!name || !slug || !startDate || !endDate) {
      return apiError("Missing required fields: name, slug, startDate, endDate");
    }

    // Check if slug already exists
    const existing = await prisma.event.findUnique({ where: { slug } });
    if (existing) {
      return apiError("Event with this slug already exists", 400);
    }

    const event = await prisma.event.create({
      data: {
        name,
        slug,
        description: description || null,
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        scheduleStatus: "DRAFT",
      },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        startDate: true,
        endDate: true,
        status: true,
        createdAt: true,
      },
    });

    return apiResponse(event, { created: true });
  } catch (error) {
    console.error("POST /api/v1/events error:", error);
    if (error instanceof SyntaxError) {
      return apiError("Invalid JSON in request body", 400);
    }
    return apiError("Failed to create event", 500);
  }
}
