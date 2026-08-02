/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from "next/server";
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

// GET - list approved reviews for a session
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string; id: string }> }
) {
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
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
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
}

// POST - submit a review
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string; id: string }> }
) {
  const ip = clientIpFromRequest(req);
  const rl = await checkRateLimitPreset("public:session-reviews", ip, "publicForm");
  if (!rl.allowed) {
    return rateLimitResponse(rl);
  }

  const { slug, id: sessionId } = await params;
  const userId = await getCurrentSubject();

  const { requirePublicEventAccess } = await import(
    "@/lib/public-event-access"
  );
  const access = await requirePublicEventAccess(req, slug);
  if (!access.ok) return access.response;
  const event = access.event;

  // Demo Mode: reject all mutations against demo-enabled events.
  const demoCheck = await checkDemoEventBySlug(slug);
  if (demoCheck.rejected) {
    return NextResponse.json({ error: demoCheck.message }, { status: demoCheck.status });
  }

  // Verify session exists and belongs to this event
  const session = await prisma.session.findFirst({
    where: { id: sessionId, eventId: event.id },
  });
  if (!session) return NextResponse.json({ error: "Session not found" }, { status: 404 });

  const body = await req.json();
  const { rating, comment, attendeeName } = body;

  if (!rating || rating < 1 || rating > 5) {
    return NextResponse.json({ error: "Rating must be 1-5" }, { status: 400 });
  }

  const safeComment =
    typeof comment === "string" ? comment.slice(0, 1000) : null;
  const safeName =
    typeof attendeeName === "string" && attendeeName.trim()
      ? attendeeName.trim().slice(0, 120)
      : "Anonymous";

  // Public session reviews: reject disallowed language (do not echo match).
  if (safeComment && detectDisallowedContent(safeComment).flagged) {
    return NextResponse.json(
      { error: MODERATION_REJECTION_MESSAGE },
      { status: 400 }
    );
  }
  if (detectDisallowedContent(safeName).flagged) {
    return NextResponse.json(
      { error: MODERATION_REJECTION_MESSAGE },
      { status: 400 }
    );
  }

  // Prevent duplicate reviews from same user
  if (userId) {
    const existing = await prisma.sessionReview.findFirst({
      where: { sessionId, clerkUserId: userId },
    });
    if (existing) {
      return NextResponse.json({ error: "You have already reviewed this session" }, { status: 409 });
    }
  }

  const review = await prisma.sessionReview.create({
    data: {
      sessionId,
      clerkUserId: userId || null,
      attendeeName: safeName,
      rating: Math.round(rating),
      comment: safeComment || null,
    },
  });

  return NextResponse.json(review, { status: 201 });
}
