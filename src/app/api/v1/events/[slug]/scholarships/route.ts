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
  parseValue,
} from "@/lib/api-validation";
import { requiredTruthy } from "@/lib/schemas";
import {
  HttpUrlValidationError,
  normalizeOptionalHttpUrl,
} from "@/lib/url-validation";
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from "@/lib/rate-limit";

const log = createLogger("slug-scholarships-route");

const scholarshipsListQuerySchema = z.object({
  status: z.string().optional(),
  category: z.string().optional(),
  search: z.string().optional(),
});

const scholarshipBodySchema = z.object({
  firstName: z.unknown().optional(),
  lastName: z.unknown().optional(),
  email: z.unknown().optional(),
  phone: z.unknown().optional(),
  organization: z.unknown().optional(),
  category: z.unknown().optional(),
  categoryDetail: z.unknown().optional(),
  careerSituation: z.unknown().optional(),
  whyAttending: z.unknown().optional(),
  linkedinUrl: z.unknown().optional(),
  xHandle: z.unknown().optional(),
  referredBy: z.unknown().optional(),
  website: z.unknown().optional(),
});

const scholarshipRequiredSchema = z.object({
  firstName: requiredTruthy,
  lastName: requiredTruthy,
  email: requiredTruthy,
  category: requiredTruthy,
  careerSituation: requiredTruthy,
  whyAttending: requiredTruthy,
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const auth = await validateApiKey(request, "scholarships:read");
    if (auth instanceof Response) return auth;

    const pagination = parsePagination(request, { envelope: "v1" });
    if (pagination instanceof Response) return pagination;
    const { page, perPage, skip, sortBy, sortDir } = pagination;

    const query = parseQuery(scholarshipsListQuerySchema, request, {
      envelope: "v1",
    });
    if (query instanceof Response) return query;
    const { status, category, search } = query;
    const { slug } = await params;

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
    if (category) where.category = category;

    if (search) {
      where.OR = [
        { firstName: { contains: search, mode: "insensitive" as const } },
        { lastName: { contains: search, mode: "insensitive" as const } },
        { email: { contains: search, mode: "insensitive" as const } },
        { organization: { contains: search, mode: "insensitive" as const } },
      ];
    }

    const [scholarships, total] = await Promise.all([
      prisma.scholarshipApplication.findMany({
        where,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          organization: true,
          category: true,
          categoryDetail: true,
          careerSituation: true,
          whyAttending: true,
          linkedinUrl: true,
          xHandle: true,
          referredBy: true,
          status: true,
          reviewedBy: true,
          reviewNotes: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { [sortBy]: sortDir },
        skip,
        take: perPage,
      }),
      prisma.scholarshipApplication.count({ where }),
    ]);

    return apiResponse(scholarships, {
      page,
      perPage,
      total,
      hasMore: skip + perPage < total,
    });
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error("GET /api/v1/events/[slug]/scholarships error:", error);
    return apiError("Failed to fetch scholarship applications", 500);
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    // Rate limit before auth/DB work — blocks scripted application spam (#499 / #94).
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset("public:v1-scholarships", ip, "publicBurst");
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const auth = await validateApiKey(request, "scholarships:write");
    if (auth instanceof Response) return auth;

    const { slug } = await params;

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

    const parsed = await parseBody(scholarshipBodySchema, request, {
      envelope: "v1",
    });
    if (parsed instanceof Response) return parsed;
    const {
      firstName,
      lastName,
      email,
      phone,
      organization,
      category,
      categoryDetail,
      careerSituation,
      whyAttending,
      linkedinUrl,
      xHandle,
      referredBy,
      website,
    } = parsed;

    // Honeypot — bots fill this; humans never see it. Pretend success so bots
    // don't learn the honeypot rejected them. (#499)
    if (typeof website === "string" && website.length > 0) {
      return apiResponse({ success: true }, { created: true });
    }

    const required = parseValue(scholarshipRequiredSchema, parsed, {
      envelope: "v1",
      message:
        "Missing required fields: firstName, lastName, email, category, careerSituation, whyAttending",
    });
    if (required instanceof Response) return required;

    const application = await prisma.scholarshipApplication.create({
      data: {
        eventId: event.id,
        firstName,
        lastName,
        email,
        phone: phone || null,
        organization: organization || null,
        category,
        categoryDetail: categoryDetail || null,
        careerSituation,
        whyAttending,
        linkedinUrl: normalizeOptionalHttpUrl(linkedinUrl, {
          label: "LinkedIn URL",
        }),
        xHandle: xHandle || null,
        referredBy: referredBy || null,
        status: "PENDING",
      } as Prisma.ScholarshipApplicationUncheckedCreateInput,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        category: true,
        status: true,
        createdAt: true,
      },
    });

    return apiResponse(application, { created: true });
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error("POST /api/v1/events/[slug]/scholarships error:", error);
    if (error instanceof SyntaxError) {
      return apiError("Invalid JSON in request body", 400);
    }
    if (error instanceof HttpUrlValidationError) {
      return apiError(error.message, 400);
    }
    return apiError("Failed to create scholarship application", 500);
  }
}
