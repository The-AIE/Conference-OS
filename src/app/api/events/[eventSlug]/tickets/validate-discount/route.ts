/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { NextRequest, NextResponse } from "next/server";

// In-memory rate limit: 20 requests/min/IP. Resets on redeploy — fine for
// this endpoint's threat model (code-guessing/brute-force), not a durable
// rate limiter. Matches the pattern in src/app/api/subscribe/route.ts.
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
  { params }: { params: Promise<{ eventSlug: string }> }
) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  if (isRateLimited(ip)) {
    return NextResponse.json(
      { error: "Too many requests. Try again in a minute." },
      { status: 429 }
    );
  }

  const { eventSlug } = await params;
  const { searchParams } = request.nextUrl;
  const code = searchParams.get("code");
  const ticketTypeId = searchParams.get("ticketTypeId");

  if (!code || !ticketTypeId) {
    return NextResponse.json(
      { error: "Missing code or ticketTypeId" },
      { status: 400 }
    );
  }

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true },
  });

  if (!event) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }

  const ticketType = await prisma.ticketType.findUnique({
    where: { id: ticketTypeId },
    select: { price: true },
  });

  if (!ticketType) {
    return NextResponse.json(
      { error: "Ticket type not found" },
      { status: 404 }
    );
  }

  const discount = await prisma.discountCode.findFirst({
    where: {
      code: code.toUpperCase(),
      eventId: event.id,
    },
  });

  if (!discount) {
    return NextResponse.json(
      { error: "Invalid discount code" },
      { status: 400 }
    );
  }

  if (discount.expiresAt && discount.expiresAt < new Date()) {
    return NextResponse.json(
      { error: "This discount code has expired" },
      { status: 400 }
    );
  }

  if (discount.maxUses && discount.uses >= discount.maxUses) {
    return NextResponse.json(
      { error: "This discount code has reached its usage limit" },
      { status: 400 }
    );
  }

  let discountedPrice = ticketType.price;
  let label = "";

  if (discount.discountPercent) {
    discountedPrice = Math.round(
      ticketType.price * (1 - discount.discountPercent / 100)
    );
    label = `${discount.discountPercent}% off applied`;
  } else if (discount.discountAmount) {
    discountedPrice = Math.max(0, ticketType.price - discount.discountAmount);
    label = `$${(discount.discountAmount / 100).toFixed(2)} off applied`;
  }

  return NextResponse.json({
    discountedPrice: Math.max(0, discountedPrice),
    label,
  });
}
