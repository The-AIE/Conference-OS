/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { z } from "zod";
import { isNextControlFlowError, parseQuery } from "@/lib/api-validation";
import { prisma } from "@/lib/db";
import { errorResponse, errorResponseFromUnknown } from "@/lib/errors";
import { applyDiscountCents, formatCentsUsd } from "@/lib/ticket-price";
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from "@/lib/rate-limit";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const validateDiscountQuerySchema = z.object({
  code: z.string().min(1),
  ticketTypeId: z.string().min(1),
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ eventSlug: string }> }
) {
  try {
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset("public:validate-discount", ip, "publicBurst");
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const { eventSlug } = await params;
    const parsed = parseQuery(validateDiscountQuerySchema, request, {
      message: "Missing code or ticketTypeId",
    });
    if (parsed instanceof Response) return parsed;
    const { code, ticketTypeId } = parsed;

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true },
    });

    if (!event) {
      return errorResponse("ERR_API_002", { message: "Event not found" });
    }

    const ticketType = await prisma.ticketType.findUnique({
      where: { id: ticketTypeId },
      select: { price: true },
    });

    if (!ticketType) {
      return errorResponse("ERR_API_002", { message: "Ticket type not found" });
    }

    const discount = await prisma.discountCode.findFirst({
      where: {
        code: code.toUpperCase(),
        eventId: event.id,
      },
    });

    if (!discount) {
      return errorResponse("ERR_API_001", { message: "Invalid discount code" });
    }

    if (discount.expiresAt && discount.expiresAt < new Date()) {
      return errorResponse("ERR_API_001", {
        message: "This discount code has expired",
      });
    }

    if (discount.maxUses && discount.uses >= discount.maxUses) {
      return errorResponse("ERR_API_001", {
        message: "This discount code has reached its usage limit",
      });
    }

    // Quote through the shared rounding authority so the price shown here is
    // the exact integer cents the checkout will charge and the receipt will
    // show (#1329). Percentage discounts floor to match the charge path; the
    // former Math.round here could quote a cent above the actual charge.
    const discountedPrice = applyDiscountCents(ticketType.price, discount);
    let label = "";
    if (discount.discountPercent) {
      label = `${discount.discountPercent}% off applied`;
    } else if (discount.discountAmount) {
      label = `${formatCentsUsd(discount.discountAmount)} off applied`;
    }

    return NextResponse.json({
      discountedPrice: Math.max(0, discountedPrice),
      label,
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
