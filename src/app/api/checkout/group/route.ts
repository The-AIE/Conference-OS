/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { INVENTORY_RESERVATION_SELECT } from '@/lib/ticketing/inventory-policy';
import { effectiveInventoryExpiresAt, runInventoryTransactionWithClient } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { createLogger } from "@/lib/logger";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import type Stripe from "stripe";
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
              select: INVENTORY_RESERVATION_SELECT,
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

    // Use the persisted Event.demoMode flag to prevent demo orders from opening Stripe Checkout
    // Sessions. Already-paid orders may still return to the group order page.
    if (order.event.demoMode === true) {
      if (order.paymentStatus === "PAID") {
        return NextResponse.redirect(
          `${appUrl}/events/${eventSlug}/register/group?order=${accessToken}`,
        );
      }
      return fail("Mutations are not permitted in Demo Mode.");
    }

    // Refuse native group checkout when the event uses external ticketing.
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
    if (order.status !== "PENDING" && order.status !== "EXPIRED")
      return fail("This group order can no longer be paid");
    // Provider lookup may cross the deadline; check the clock after it returns.
    const existing = order.stripeCheckoutSessionId
      ? await stripe.checkout.sessions.retrieve(order.stripeCheckoutSessionId)
      : null;
    const reservationDeadline = order.seats.reduce<Date | null>(
      (earliest, seat) => {
        const deadline = seat.registration ? effectiveInventoryExpiresAt(seat.registration) : null;
        return !deadline || (earliest && earliest <= deadline)
          ? earliest
          : deadline;
      },
      null,
    );
    if (
      order.status === "EXPIRED" ||
      !reservationDeadline ||
      reservationDeadline.getTime() <= Date.now() ||
      order.seats.some(
        (seat) =>
          seat.registration?.status !== "PENDING" ||
          !seat.registration.inventoryExpiresAt,
      )
    ) {
      // Provider completion must not override a locally rejected/refunded order.
      const recoverPaidOrder = async (session: typeof existing) => {
        const current = await prisma.groupOrder.findUnique({ where: { id: order.id },
          select: { status: true, paymentStatus: true, stripeCheckoutSessionId: true } });
        if (current && ((current.status === "ACTIVE" && current.paymentStatus === "PAID") ||
          ((current.status === "PENDING" || current.status === "EXPIRED") &&
            (current.paymentStatus === "PENDING" || current.paymentStatus === "EXPIRED") &&
            current.stripeCheckoutSessionId === order.stripeCheckoutSessionId &&
            session?.status === "complete" && session.payment_status === "paid"))) {
          return NextResponse.redirect(`${appUrl}/events/${eventSlug}/register/group?order=${accessToken}`);
        }
        return fail("Could not start group checkout");
      };
      if (order.stripeCheckoutSessionId) {
        if (existing?.status === "complete" && existing.payment_status === "paid") {
          return await recoverPaidOrder(existing);
        }
        if (existing?.status === "open") {
          try { await stripe.checkout.sessions.expire(order.stripeCheckoutSessionId); }
          catch {
            // Capture may have won. Keep inventory unchanged unless expiry succeeds.
            const currentSession = await stripe.checkout.sessions.retrieve(order.stripeCheckoutSessionId)
              .catch(() => null); // Fail closed on provider uncertainty; still check local settlement.
            return await recoverPaidOrder(currentSession);
          }
        }
      }
      await runInventoryTransactionWithClient(prisma, async tx => {
        const expired = await tx.groupOrder.updateMany({
          // A session linked after our read has not been closed. Leave that
          // order pending so a retry can close it before expiring inventory.
          where: { id: order.id, status: "PENDING", paymentStatus: { not: "PAID" }, stripeCheckoutSessionId: order.stripeCheckoutSessionId },
          data: { status: "EXPIRED", paymentStatus: "EXPIRED" },
        });
        if (expired.count === 1) await tx.registration.updateMany({
          where: { groupSeat: { groupOrderId: order.id }, status: "PENDING" },
          data: { status: "CANCELLED" },
        });
      });
      invalidatePublicTicketRemainingCounts();
      return fail("The group seat hold expired; create a new order");
    }
    if (existing) {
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
    // Stripe needs at least 30 minutes at receipt. Leave a transport margin;
    // refusing a new session must not destroy a still-valid inventory hold.
    if (reservationDeadline.getTime() < Date.now() + 32 * 60 * 1000) {
      return fail("Too little time remains to open a new card checkout. Your seats remain held until the hold expires.");
    }
    const expiresAt = Math.floor(reservationDeadline.getTime() / 1000);
    const stableIdempotencyKey = `conference-os-group-${order.id}`;
    const sessionParams = {
      mode: "payment",
      allowed_payment_method_types: ["card"],
      customer_email: order.purchaserEmail,
      // Enable Stripe Tax calculation; each organizer must register the applicable jurisdictions before
      // going live.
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
        // TODO: Supply a custom statement descriptor from Organization.statementDescriptor, which
        // exists but is not yet wired into payment_intent_data.
        metadata: { groupOrderId: order.id, eventId: order.eventId },
      },
      expires_at: expiresAt,
      success_url: `${appUrl}/events/${eventSlug}/register/group?order=${accessToken}`,
      cancel_url: `${appUrl}/events/${eventSlug}/register/group?order=${accessToken}`,
    } satisfies Stripe.Checkout.SessionCreateParams;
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
