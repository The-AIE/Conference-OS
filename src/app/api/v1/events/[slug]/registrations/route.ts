/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { notifySlackRegistrationConfirmed } from "@/lib/integrations/slack-notifications";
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
  const auth = await validateApiKey(request, "registrations:read");
  if (auth instanceof Response) return auth;

  const { page, perPage, skip, sortBy, sortDir } = paginationParams(request);
  const url = new URL(request.url);
  const status = url.searchParams.get("status");
  const ticketType = url.searchParams.get("ticketType");
  const checkedIn = url.searchParams.get("checkedIn");
  const search = url.searchParams.get("search");
  const { slug } = await params;

  try {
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

    const where: Record<string, unknown> = { eventId: event.id };

    if (status) where.status = status;
    if (ticketType) where.ticketTypeId = ticketType;
    if (checkedIn === "true") where.checkInAt = { not: null };
    if (checkedIn === "false") where.checkInAt = null;

    if (search) {
      where.OR = [
        { firstName: { contains: search, mode: "insensitive" as const } },
        { lastName: { contains: search, mode: "insensitive" as const } },
        { email: { contains: search, mode: "insensitive" as const } },
        { qrCode: { contains: search, mode: "insensitive" as const } },
      ];
    }

    const [registrations, total] = await Promise.all([
      prisma.registration.findMany({
        where,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          avatarUrl: true,
          organization: true,
          jobTitle: true,
          xHandle: true,
          linkedinUrl: true,
          checkInAt: true,
          qrCode: true,
          status: true,
          isScholarship: true,
          ticketType: {
            select: {
              id: true,
              name: true,
              price: true,
            },
          },
          createdAt: true,
        },
        orderBy: { [sortBy]: sortDir },
        skip,
        take: perPage,
      }),
      prisma.registration.count({ where }),
    ]);

    return apiResponse(registrations, {
      page,
      perPage,
      total,
      hasMore: skip + perPage < total,
    });
  } catch (error) {
    console.error("GET /api/v1/events/[slug]/registrations error:", error);
    return apiError("Failed to fetch registrations", 500);
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const auth = await validateApiKey(request, "registrations:write");
  if (auth instanceof Response) return auth;

  const { slug } = await params;

  try {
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

    const body = await request.json();
    const {
      firstName,
      lastName,
      email,
      ticketTypeId,
      organization,
      jobTitle,
      xHandle,
      linkedinUrl,
      status,
      isScholarship,
      clerkUserId,
    } = body;

    if (!firstName || !lastName || !email || !ticketTypeId) {
      return apiError(
        "Missing required fields: firstName, lastName, email, ticketTypeId"
      );
    }

    // Verify ticket type exists and belongs to event
    const ticketType = await prisma.ticketType.findUnique({
      where: { id: ticketTypeId },
      select: { eventId: true },
    });

    if (!ticketType || ticketType.eventId !== event.id) {
      return apiError("Invalid ticket type for this event", 400);
    }

    const registration = await prisma.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId,
        clerkUserId: clerkUserId || email,
        firstName,
        lastName,
        email,
        organization: organization || null,
        jobTitle: jobTitle || null,
        xHandle: xHandle || null,
        linkedinUrl: linkedinUrl || null,
        status: status || "CONFIRMED",
        isScholarship: isScholarship || false,
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        organization: true,
        jobTitle: true,
        status: true,
        isScholarship: true,
        qrCode: true,
        ticketType: {
          select: {
            id: true,
            name: true,
          },
        },
        createdAt: true,
      },
    });

    if (
      registration.status === "GROUP_RESERVED" ||
      registration.status === "CONFIRMED" ||
      registration.status === "CHECKED_IN"
    ) {
      await notifySlackRegistrationConfirmed({
        eventId: event.id,
        sourceKey: `registration:${registration.id}`,
      });
    }

    return apiResponse(registration, { created: true });
  } catch (error) {
    console.error("POST /api/v1/events/[slug]/registrations error:", error);
    if (error instanceof SyntaxError) {
      return apiError("Invalid JSON in request body", 400);
    }
    return apiError("Failed to create registration", 500);
  }
}
