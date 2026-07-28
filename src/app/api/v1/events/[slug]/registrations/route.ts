/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from "next/server";
import { RegistrationStatus, type Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { notifySlackRegistrationConfirmed } from "@/lib/integrations/slack-notifications";
import { notifyDiscordRegistrationConfirmed } from "@/lib/integrations/discord-notifications";
import {
  createRegistrationWithInventory,
  isInventorySerializationFailure,
  TicketInventoryError,
} from "@/app/(public)/events/[eventSlug]/register/inventory";
import {
  validateApiKey,
  apiResponse,
  apiError,
  paginationParams,
} from "@/lib/api-auth";

const INVENTORY_OCCUPYING_STATUSES = new Set<RegistrationStatus>([
  RegistrationStatus.PENDING,
  RegistrationStatus.CONFIRMED,
]);

const REGISTRATION_STATUSES_REQUIRING_DEDICATED_WORKFLOWS =
  new Set<RegistrationStatus>([
    RegistrationStatus.GROUP_RESERVED,
    RegistrationStatus.CHECKED_IN,
  ]);

function isRegistrationStatus(value: unknown): value is RegistrationStatus {
  return (
    typeof value === "string" &&
    Object.values(RegistrationStatus).includes(value as RegistrationStatus)
  );
}

function hasUnsupportedCapacityOverride(body: Record<string, unknown>) {
  return "capacityOverride" in body || "overrideCapacity" in body;
}

function inventoryErrorResponse(error: TicketInventoryError) {
  switch (error.code) {
    case "EVENT_NOT_FOUND":
      return apiError(error.message, 404, error.code);
    case "TICKET_SOLD_OUT":
    case "EVENT_SOLD_OUT":
    case "SALES_CLOSED":
    case "TIER_LOCKED":
      return apiError(error.message, 409, error.code);
    case "TICKET_NOT_FOUND":
      return apiError("Invalid ticket type for this event", 400, error.code);
  }
}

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
      return apiError("Event not found", 404, "EVENT_NOT_FOUND");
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
          inventoryExpiresAt: true,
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
      return apiError("Event not found", 404, "EVENT_NOT_FOUND");
    }
    if (auth.eventId !== null && auth.eventId !== event.id) {
      return apiError("API key is not authorized for this event", 403);
    }

    const parsedBody: unknown = await request.json();
    if (
      !parsedBody ||
      typeof parsedBody !== "object" ||
      Array.isArray(parsedBody)
    ) {
      return apiError(
        "Request body must be a JSON object",
        400,
        "INVALID_REQUEST"
      );
    }

    const body = parsedBody as Record<string, unknown>;
    if (hasUnsupportedCapacityOverride(body)) {
      return apiError(
        "Capacity overrides are not supported by this endpoint",
        400,
        "CAPACITY_OVERRIDE_UNSUPPORTED"
      );
    }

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

    if (
      typeof firstName !== "string" ||
      !firstName.trim() ||
      typeof lastName !== "string" ||
      !lastName.trim() ||
      typeof email !== "string" ||
      !email.trim() ||
      typeof ticketTypeId !== "string" ||
      !ticketTypeId
    ) {
      return apiError(
        "Missing required fields: firstName, lastName, email, ticketTypeId",
        400,
        "INVALID_REQUEST"
      );
    }

    const registrationStatus =
      status === undefined ? RegistrationStatus.CONFIRMED : status;
    if (!isRegistrationStatus(registrationStatus)) {
      return apiError("Invalid registration status", 400, "INVALID_STATUS");
    }
    if (
      REGISTRATION_STATUSES_REQUIRING_DEDICATED_WORKFLOWS.has(
        registrationStatus
      )
    ) {
      return apiError(
        registrationStatus === RegistrationStatus.CHECKED_IN
          ? "Use the check-in endpoint to create check-in state"
          : "Use the group registration workflow to reserve group inventory",
        400,
        "STATUS_REQUIRES_WORKFLOW"
      );
    }

    // Verify ticket type exists and belongs to event
    const ticketType = await prisma.ticketType.findUnique({
      where: { id: ticketTypeId },
      select: { id: true, eventId: true, name: true },
    });

    if (!ticketType || ticketType.eventId !== event.id) {
      return apiError(
        "Invalid ticket type for this event",
        400,
        "INVALID_TICKET_TYPE"
      );
    }

    const registrationData: Prisma.RegistrationUncheckedCreateInput = {
      eventId: event.id,
      ticketTypeId,
      clerkUserId:
        typeof clerkUserId === "string" && clerkUserId ? clerkUserId : email,
      firstName,
      lastName,
      email,
      organization: typeof organization === "string" ? organization : null,
      jobTitle: typeof jobTitle === "string" ? jobTitle : null,
      xHandle: typeof xHandle === "string" ? xHandle : null,
      linkedinUrl: typeof linkedinUrl === "string" ? linkedinUrl : null,
      status: registrationStatus,
      isScholarship: isScholarship === true,
    };

    const registration = INVENTORY_OCCUPYING_STATUSES.has(registrationStatus)
      ? await createRegistrationWithInventory({
          data: registrationData,
          // API keys support administrative imports while public sales are closed,
          // but they never bypass ticket or event capacity.
          requireTicketSalesOpen: false,
        })
      : await prisma.registration.create({ data: registrationData });

    // #876: link registration to org CrmContact (same identity as CSV prospects).
    try {
      const { linkSubjectToContactByEmail } = await import(
        '@/lib/crm/contact-spine'
      );
      await linkSubjectToContactByEmail({
        email: registration.email,
        eventId: event.id,
        subjectKind: 'REGISTRATION',
        subjectId: registration.id,
        firstName: registration.firstName,
        lastName: registration.lastName,
        companyName: registration.organization,
        source: 'registration',
      });
    } catch (linkErr) {
      console.error('crm contact link after registration failed:', linkErr);
    }

    if (registration.status === RegistrationStatus.CONFIRMED) {
      await notifySlackRegistrationConfirmed({
        eventId: event.id,
        sourceKey: `registration:${registration.id}`,
      });
      await notifyDiscordRegistrationConfirmed({
        eventId: event.id,
        sourceKey: `registration:${registration.id}`,
      });
    }

    return apiResponse(
      {
        id: registration.id,
        firstName: registration.firstName,
        lastName: registration.lastName,
        email: registration.email,
        organization: registration.organization,
        jobTitle: registration.jobTitle,
        status: registration.status,
        inventoryExpiresAt: registration.inventoryExpiresAt,
        isScholarship: registration.isScholarship,
        qrCode: registration.qrCode,
        ticketType: {
          id: ticketType.id,
          name: ticketType.name,
        },
        createdAt: registration.createdAt,
      },
      { created: true }
    );
  } catch (error) {
    console.error("POST /api/v1/events/[slug]/registrations error:", error);
    if (error instanceof SyntaxError) {
      return apiError("Invalid JSON in request body", 400, "INVALID_JSON");
    }
    if (error instanceof TicketInventoryError) {
      return inventoryErrorResponse(error);
    }
    if (isInventorySerializationFailure(error)) {
      return apiError(
        "Ticket inventory is busy; retry the request",
        503,
        "INVENTORY_BUSY"
      );
    }
    return apiError("Failed to create registration", 500);
  }
}
