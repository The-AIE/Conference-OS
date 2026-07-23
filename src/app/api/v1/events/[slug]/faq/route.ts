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
  const auth = await validateApiKey(request, "faq:read");
  if (auth instanceof Response) return auth;

  const { page, perPage, skip, sortBy, sortDir } = paginationParams(request);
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
    console.error("GET /api/v1/events/[slug]/faq error:", error);
    return apiError("Failed to fetch FAQ items", 500);
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const auth = await validateApiKey(request, "faq:write");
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
    const { question, answer, category, displayOrder, isPublished } = body;

    if (!question || !answer) {
      return apiError("Missing required fields: question, answer");
    }

    const faqItem = await prisma.faqItem.create({
      data: {
        eventId: event.id,
        question,
        answer,
        category: category || null,
        displayOrder: displayOrder || 0,
        isPublished: isPublished !== false,
      },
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
    console.error("POST /api/v1/events/[slug]/faq error:", error);
    if (error instanceof SyntaxError) {
      return apiError("Invalid JSON in request body", 400);
    }
    return apiError("Failed to create FAQ item", 500);
  }
}
