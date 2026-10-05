/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createLogger } from "@/lib/logger";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { isNextControlFlowError, parseQuery } from "@/lib/api-validation";
import { prisma } from "@/lib/db";
import { stripe } from "@/lib/stripe";
import {
  hasExternalTicketConfigured,
  nativePaidCheckoutBlockedReason,
  readExternalTicketUrl,
} from "@/lib/external-ticket";
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';

const log = createLogger("checkout-group-route");
const EVENT_TICKET_TAX_CODE = "txcd_20030000"; // General admission — event tickets

function isStripeIdempotencyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    type?: unknown;
    rawType?: unknown;
    raw?: { type?: unknown };
  };
  return (
    candidate.type === "StripeIdempotencyError" ||
    candidate.rawType === "idempotency_error" ||
    candidate.raw?.type === "idempotency_error"
  );
}

const groupCheckoutQuerySchema = z.object({
  eventSlug: z.string().optional(),
  order: z.string().optional(),
});

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || url.origin;
  try {
    const parsed = parseQuery(groupCheckoutQuerySchema, request);
    if (parsed instanceof Response) return parsed;
    const eventSlug = parsed.eventSlug || "";
    const accessToken = parsed.order;
    const fail = (message: string) =>
      NextResponse.redirect(
        `${appUrl}/events/${eventSlug}/register/group?error=${encodeURIComponent(message)}`,
      );
    if (!accessToken || !process.env.STRIPE_SECRET_KEY)
      return fail("Card payment is not configured");
    const order = await prisma.groupOrder.findUnique({
      where: { accessToken },
      include: {
        event: true,
        ticketType: true,
        seats: {
          select: {
            registration: {
              select: { inventoryExpiresAt: true, status: true },
            },
          },
        },
      },
    });
    if (
      !order ||
      order.event.slug !== eventSlug ||
      order.paymentMethod !== "STRIPE"
    )
      return fail("Group order not found");

    // #1425: demoMode events must never open a Stripe Checkout Session.
    // Read the persisted Event.demoMode flag (already loaded with the order),
    // not a client-supplied parameter. Already-paid orders can still land on
    // the group order page; pending paid demo tickets are refused here.
    if (order.event.demoMode === true) {
      if (order.paymentStatus === "PAID") {
        return NextResponse.redirect(
          `${appUrl}/events/${eventSlug}/register/group?order=${accessToken}`,
        );
      }
      return fail("Mutations are not permitted in Demo Mode.");
    }

    // #784: refuse native group Stripe checkout when third-party ticketing is on.
    if (hasExternalTicketConfigured(order.event.externalTicketUrl)) {
      const external = readExternalTicketUrl(order.event.externalTicketUrl);
      if (external) {
        return NextResponse.redirect(external);
      }
      return fail(
        nativePaidCheckoutBlockedReason(order.event.externalTicketUrl) ??
          "Native checkout is disabled for this event.",
      );
    }
    if (order.paymentStatus === "PAID")
      return NextResponse.redirect(
        `${appUrl}/events/${eventSlug}/register/group?order=${accessToken}`,
      );
    if (order.status !== "PENDING")
      return fail("This group order can no longer be paid");
    const reservationDeadline = order.seats.reduce<Date | null>(
      (earliest, seat) => {
        const deadline = seat.registration?.inventoryExpiresAt ?? null;
        return !deadline || (earliest && earliest <= deadline)
          ? earliest
          : deadline;
      },
      null,
    );
    if (
      !reservationDeadline ||
      reservationDeadline.getTime() < Date.now() + 30 * 60 * 1000 ||
      order.seats.some(
        (seat) =>
          seat.registration?.status !== "PENDING" ||
          !seat.registration.inventoryExpiresAt,
      )
    ) {
      await prisma.$transaction([
        prisma.registration.updateMany({
          where: { groupSeat: { groupOrderId: order.id }, status: "PENDING" },
          data: { status: "CANCELLED" },
        }),
        prisma.groupOrder.update({
          where: { id: order.id },
          data: { status: "EXPIRED", paymentStatus: "EXPIRED" },
        }),
      ]);
      invalidatePublicTicketRemainingCounts();
      return fail("The group seat hold expired; create a new order");
    }
    if (order.stripeCheckoutSessionId) {
      const existing = await stripe.checkout.sessions.retrieve(
        order.stripeCheckoutSessionId,
      );
      if (existing.status === "open" && existing.url)
        return NextResponse.redirect(existing.url);
      // Stripe paid but webhook may not have flipped paymentStatus yet —
      // mirror single-registration checkout: send to the order page, not a
      // second create (idempotency key would return the completed session and
      // the link update would fail with a confusing error).
      if (
        existing.status === "complete" &&
        existing.payment_status === "paid"
      ) {
        return NextResponse.redirect(
          `${appUrl}/events/${eventSlug}/register/group?order=${accessToken}`,
        );
      }
    }
    const expiresAt = Math.floor(reservationDeadline.getTime() / 1000);
    const stableIdempotencyKey = `conference-os-group-${order.id}`;
    const sessionParams = {
      mode: "payment",
      payment_method_types: ["card"],
      customer_email: order.purchaserEmail,
      // #20: Stripe Tax capability. Jurisdiction registration is a per-organizer
      // go-live action (same pattern as #92), not configured in application code.
      automatic_tax: { enabled: true },
      line_items: [
        {
          price_data: {
            currency: order.currency,
            product_data: {
              name: `${order.quantity} × ${order.ticketType.name}`,
              tax_code: EVENT_TICKET_TAX_CODE,
            },
            unit_amount: order.unitPriceCents,
            tax_behavior: "exclusive" as const,
          },
          quantity: order.quantity,
        },
      ],
      metadata: { groupOrderId: order.id, eventId: order.eventId },
      payment_intent_data: {
        // TODO(#20): set statement_descriptor from Organization.statementDescriptor once that field lands
        metadata: { groupOrderId: order.id, eventId: order.eventId },
      },
      expires_at: expiresAt,
      success_url: `${appUrl}/events/${eventSlug}/register/group?order=${accessToken}`,
      cancel_url: `${appUrl}/events/${eventSlug}/register/group?order=${accessToken}`,
    };
    let session;
    try {
      session = await stripe.checkout.sessions.create(sessionParams, {
        idempotencyKey: stableIdempotencyKey,
      });
    } catch (error) {
      if (!isStripeIdempotencyError(error)) throw error;
      const latest = await prisma.groupOrder.findUnique({
        where: { id: order.id },
        select: { stripeCheckoutSessionId: true },
      });
      if (latest?.stripeCheckoutSessionId) {
        const existing = await stripe.checkout.sessions.retrieve(
          latest.stripeCheckoutSessionId,
        );
        if (existing.status === "open" && existing.url)
          return NextResponse.redirect(existing.url);
        if (
          existing.status === "complete" &&
          existing.payment_status === "paid"
        ) {
          return NextResponse.redirect(
            `${appUrl}/events/${eventSlug}/register/group?order=${accessToken}`,
          );
        }
      }
      session = await stripe.checkout.sessions.create(sessionParams, {
        idempotencyKey: `${stableIdempotencyKey}-r${Date.now()}`,
      });
    }
    if (!session.url) return fail("Could not start group checkout");
    const linked = await prisma.groupOrder.updateMany({
      where: {
        id: order.id,
        status: "PENDING",
        OR: [
          { stripeCheckoutSessionId: null },
          { stripeCheckoutSessionId: session.id },
        ],
      },
      data: { stripeCheckoutSessionId: session.id },
    });
    if (linked.count !== 1) {
      const current = await prisma.groupOrder.findUnique({
        where: { id: order.id },
        select: { stripeCheckoutSessionId: true, status: true },
      });
      if (current?.stripeCheckoutSessionId === session.id) {
        // Ours is on file. Fall through when still PENDING; otherwise fail
        // closed without expiring the stored session.
        if (current.status !== "PENDING") {
          return fail("Group order changed while checkout opened");
        }
      } else {
        // Different or absent session — expire ours, not the stored one.
        await stripe.checkout.sessions.expire(session.id).catch(() => null);
        return fail("Group order changed while checkout opened");
      }
    }
    await prisma.registration.updateMany({
      where: { groupSeat: { groupOrderId: order.id }, status: "PENDING" },
      data: { stripeCheckoutSessionId: session.id },
    });
    return NextResponse.redirect(session.url);
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error(
      "Group checkout error:",
      error instanceof Error ? error.message : "unknown",
    );
    const eventSlug =
      new URL(request.url).searchParams.get("eventSlug") || "";
    return NextResponse.redirect(
      `${appUrl}/events/${eventSlug}/register/group?error=${encodeURIComponent(
        "Could not start group checkout",
      )}`,
    );
  }
}
