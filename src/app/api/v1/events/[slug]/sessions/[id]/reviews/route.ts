/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { checkDemoEventBySlug } from "@/lib/demo-mode-guard";
import {
  MODERATION_REJECTION_MESSAGE,
  detectDisallowedContent,
} from "@/lib/moderation";
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from "@/lib/rate-limit";
import { getCurrentSubject } from "@/lib/auth";
import {
  isNextControlFlowError,
  parseBody,
} from "@/lib/api-validation";
import { errorResponse, errorResponseFromUnknown } from "@/lib/errors";

const sessionReviewBodySchema = z.object({
  rating: z.unknown().optional(),
  comment: z.preprocess(
    (value) => (typeof value === "string" ? value : undefined),
    z.string().optional()
  ),
  attendeeName: z.preprocess(
    (value) => (typeof value === "string" ? value : undefined),
    z.string().optional()
  ),
});

// GET - list approved reviews for a session
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string; id: string }> }
) {
  try {
    const { slug, id: sessionId } = await params;

    const { requirePublicEventAccess } = await import(
      "@/lib/public-event-access"
    );
    const access = await requirePublicEventAccess(req, slug);
    if (!access.ok) return access.response;
    const event = access.event;

    // Scope reviews to sessions that belong to this event (never trust sessionId alone).
    const session = await prisma.session.findFirst({
      where: { id: sessionId, eventId: event.id },
      select: { id: true },
    });
    if (!session) {
      return errorResponse("ERR_API_002", { message: "Session not found" });
    }

    const reviews = await prisma.sessionReview.findMany({
      where: { sessionId: session.id, status: "APPROVED" },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        rating: true,
        comment: true,
        attendeeName: true,
        isHighlighted: true,
        createdAt: true,
      },
    });

    const avg = reviews.length > 0
      ? reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length
      : 0;

    return NextResponse.json({ reviews, averageRating: Math.round(avg * 10) / 10, count: reviews.length });
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    return errorResponseFromUnknown(error);
  }
}

// POST - submit a review
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string; id: string }> }
) {
  try {
    const ip = clientIpFromRequest(req);
    const rl = await checkRateLimitPreset("public:session-reviews", ip, "publicForm");
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const { slug, id: sessionId } = await params;
    let userId: string | null = null;
    try {
      userId = await getCurrentSubject();
    } catch {
      // Identity-unknown: keep the existing anonymous-attribution path
      // rather than a false 401. Reviews are allowed without a session.
      userId = null;
    }

    const { requirePublicEventAccess } = await import(
      "@/lib/public-event-access"
    );
    const access = await requirePublicEventAccess(req, slug);
    if (!access.ok) return access.response;
    const event = access.event;

    // Demo Mode: reject all mutations against demo-enabled events.
    const demoCheck = await checkDemoEventBySlug(slug);
    if (demoCheck.rejected) {
      return errorResponse("ERR_AUTH_002", {
        message: demoCheck.message,
      });
    }

    // Verify session exists and belongs to this event
    const session = await prisma.session.findFirst({
      where: { id: sessionId, eventId: event.id },
    });
    if (!session) {
      return errorResponse("ERR_API_002", { message: "Session not found" });
    }

    const parsed = await parseBody(sessionReviewBodySchema, req);
    if (parsed instanceof Response) return parsed;
    const { rating, comment, attendeeName } = parsed;

    if (!rating || (rating as number) < 1 || (rating as number) > 5) {
      return errorResponse("ERR_API_001", { message: "Rating must be 1-5" });
    }

    const safeComment =
      typeof comment === "string" ? comment.slice(0, 1000) : null;
    const safeName =
      typeof attendeeName === "string" && attendeeName.trim()
        ? attendeeName.trim().slice(0, 120)
        : "Anonymous";

    // Public session reviews: reject disallowed language (do not echo match).
    if (safeComment && detectDisallowedContent(safeComment).flagged) {
      return errorResponse("ERR_API_001", {
        message: MODERATION_REJECTION_MESSAGE,
      });
    }
    if (detectDisallowedContent(safeName).flagged) {
      return errorResponse("ERR_API_001", {
        message: MODERATION_REJECTION_MESSAGE,
      });
    }

    // Prevent duplicate reviews from same user
    if (userId) {
      const existing = await prisma.sessionReview.findFirst({
        where: { sessionId, clerkUserId: userId },
      });
      if (existing) {
        return errorResponse("ERR_API_006", {
          message: "You have already reviewed this session",
        });
      }
    }

    const review = await prisma.sessionReview.create({
      data: {
        sessionId,
        clerkUserId: userId || null,
        attendeeName: safeName,
        rating: Math.round(rating as number),
        comment: safeComment || null,
      },
    });

    return NextResponse.json(review, { status: 201 });
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    return errorResponseFromUnknown(error);
  }
}
