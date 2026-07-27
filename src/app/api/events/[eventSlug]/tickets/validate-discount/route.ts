/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from "@/lib/rate-limit";
import { NextRequest, NextResponse } from "next/server";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ eventSlug: string }> }
) {
  const ip = clientIpFromRequest(request);
  const rl = await checkRateLimitPreset("public:validate-discount", ip, "publicBurst");
  if (!rl.allowed) {
    return rateLimitResponse(rl);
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
