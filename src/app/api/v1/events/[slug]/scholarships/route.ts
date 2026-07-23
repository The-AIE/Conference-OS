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
import {
  HttpUrlValidationError,
  normalizeOptionalHttpUrl,
} from "@/lib/url-validation";

// In-memory rate limit: 20 requests/min/IP. Resets on redeploy — fine for
// this endpoint's threat model (application spam / review-queue flooding),
// not a durable rate limiter. Matches the pattern in
// src/app/api/subscribe/route.ts and validate-discount/route.ts. (#499)
const hits = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 60_000;
const LIMIT = 20;

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now > entry.resetAt) {
    hits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > LIMIT;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const auth = await validateApiKey(request, "scholarships:read");
  if (auth instanceof Response) return auth;

  const { page, perPage, skip, sortBy, sortDir } = paginationParams(request);
  const url = new URL(request.url);
  const status = url.searchParams.get("status");
  const category = url.searchParams.get("category");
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
    console.error("GET /api/v1/events/[slug]/scholarships error:", error);
    return apiError("Failed to fetch scholarship applications", 500);
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  // Rate limit before auth/DB work — blocks scripted application spam (#499).
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "unknown";
  if (isRateLimited(ip)) {
    return apiError("Too many requests. Try again in a minute.", 429);
  }

  const auth = await validateApiKey(request, "scholarships:write");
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
    } = body;

    // Honeypot — bots fill this; humans never see it. Pretend success so bots
    // don't learn the honeypot rejected them. (#499)
    if (typeof website === "string" && website.length > 0) {
      return apiResponse({ success: true }, { created: true });
    }

    if (
      !firstName ||
      !lastName ||
      !email ||
      !category ||
      !careerSituation ||
      !whyAttending
    ) {
      return apiError(
        "Missing required fields: firstName, lastName, email, category, careerSituation, whyAttending"
      );
    }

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
      },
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
    console.error("POST /api/v1/events/[slug]/scholarships error:", error);
    if (error instanceof SyntaxError) {
      return apiError("Invalid JSON in request body", 400);
    }
    if (error instanceof HttpUrlValidationError) {
      return apiError(error.message, 400);
    }
    return apiError("Failed to create scholarship application", 500);
  }
}
