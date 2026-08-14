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

const createFaqBodySchema = z.object({
  question: requiredTruthy,
  answer: requiredTruthy,
  category: z.unknown().optional(),
  displayOrder: z.unknown().optional(),
  isPublished: z.unknown().optional(),
});

const log = createLogger("slug-faq-route");

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const auth = await validateApiKey(request, "faq:read");
    if (auth instanceof Response) return auth;

    const pagination = parsePagination(request, { envelope: "v1" });
    if (pagination instanceof Response) return pagination;
    const { page, perPage, skip, sortBy, sortDir } = pagination;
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

    const [faqItems, total] = await Promise.all([
      prisma.faqItem.findMany({
        where: { eventId: event.id },
        select: {
          id: true,
          question: true,
          answer: true,
          category: true,
          displayOrder: true,
          isPublished: true,
          createdAt: true,
        },
        orderBy: { [sortBy]: sortDir },
        skip,
        take: perPage,
      }),
      prisma.faqItem.count({ where: { eventId: event.id } }),
    ]);

    return apiResponse(faqItems, {
      page,
      perPage,
      total,
      hasMore: skip + perPage < total,
    });
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error("GET /api/v1/events/[slug]/faq error:", error);
    return apiError("Failed to fetch FAQ items", 500);
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const auth = await validateApiKey(request, "faq:write");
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

    const parsed = await parseBody(createFaqBodySchema, request, {
      envelope: "v1",
      message: "Missing required fields: question, answer",
    });
    if (parsed instanceof Response) return parsed;
    const { question, answer, category, displayOrder, isPublished } = parsed;

    const faqItem = await prisma.faqItem.create({
      data: {
        eventId: event.id,
        question,
        answer,
        category: category || null,
        displayOrder: displayOrder || 0,
        isPublished: isPublished !== false,
      } as Prisma.FaqItemUncheckedCreateInput,
      select: {
        id: true,
        question: true,
        answer: true,
        category: true,
        displayOrder: true,
        isPublished: true,
        createdAt: true,
      },
    });

    return apiResponse(faqItem, { created: true });
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error("POST /api/v1/events/[slug]/faq error:", error);
    if (error instanceof SyntaxError) {
      return apiError("Invalid JSON in request body", 400);
    }
    return apiError("Failed to create FAQ item", 500);
  }
}
