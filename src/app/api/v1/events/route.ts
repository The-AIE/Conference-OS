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
  parseQuery,
} from "@/lib/api-validation";
import { requiredTruthy } from "@/lib/schemas";

const eventsListQuerySchema = z.object({
  search: z.string().optional(),
});

const createEventBodySchema = z.object({
  name: requiredTruthy,
  slug: requiredTruthy,
  description: z.unknown().optional(),
  startDate: requiredTruthy,
  endDate: requiredTruthy,
});

const log = createLogger("v1-events-route");

export async function GET(request: NextRequest) {
  try {
    const auth = await validateApiKey(request, "events:read");
    if (auth instanceof Response) return auth;

    const pagination = parsePagination(request, { envelope: "v1" });
    if (pagination instanceof Response) return pagination;
    const { page, perPage, skip, sortBy, sortDir } = pagination;

    const query = parseQuery(eventsListQuerySchema, request, { envelope: "v1" });
    if (query instanceof Response) return query;
    const { search } = query;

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
    if (isNextControlFlowError(error)) throw error;
    log.error("GET /api/v1/events error:", error);
    return apiError("Failed to fetch events", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await validateApiKey(request, "events:write");
    if (auth instanceof Response) return auth;

    // Creating a new event is an account-level action; a key scoped to one
    // event must not be able to mint another.
    if (auth.eventId !== null) {
      return apiError("API key is not authorized to create events", 403);
    }

    const parsed = await parseBody(createEventBodySchema, request, {
      envelope: "v1",
      message: "Missing required fields: name, slug, startDate, endDate",
    });
    if (parsed instanceof Response) return parsed;
    const { name, slug, description, startDate, endDate } = parsed;

    // Check if slug already exists
    const existing = await prisma.event.findUnique({
      where: { slug } as { slug: string },
    });
    if (existing) {
      return apiError("Event with this slug already exists", 409);
    }

    const event = await prisma.event.create({
      data: {
        name,
        slug,
        description: description || null,
        startDate: new Date(startDate as string | number | Date),
        endDate: new Date(endDate as string | number | Date),
        scheduleStatus: "DRAFT",
      } as Prisma.EventUncheckedCreateInput,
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
    if (isNextControlFlowError(error)) throw error;
    log.error("POST /api/v1/events error:", error);
    if (error instanceof SyntaxError) {
      return apiError("Invalid JSON in request body", 400);
    }
    return apiError("Failed to create event", 500);
  }
}
