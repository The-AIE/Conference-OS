/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { INVENTORY_RESERVATION_SELECT } from '@/lib/ticketing/inventory-policy';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { z } from 'zod';
import { isNextControlFlowError, parseQuery } from '@/lib/api-validation';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { applyDiscountCents } from '@/lib/ticket-price';
import {
  checkoutExpiresAtFromReservation,
  effectiveInventoryExpiresAt,
  hasActiveInventoryReservation,
} from '@/app/(public)/events/[eventSlug]/register/inventory';
import {
  errorResponse,
  formatErrorForUser,
  type ErrorCode,
} from '@/lib/errors';
import { createLogger } from '@/lib/logger';
import {
  hasExternalTicketConfigured,
  nativePaidCheckoutBlockedReason,
  readExternalTicketUrl,
} from '@/lib/external-ticket';
import {
  buildConfirmationUrl,
  confirmationTokenProvesRegistration,
} from '@/lib/confirmation-token';
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';

const log = createLogger('checkout');
const STRIPE_MINIMUM_EXPIRY_MS = 30 * 60 * 1000;
const EVENT_TICKET_TAX_CODE = 'txcd_20030000'; // General admission — event tickets

async function cancelPendingRegistration(registrationId: string) {
  const cancelled = await prisma.registration.updateMany({
    where: { id: registrationId, status: 'PENDING' },
    data: { status: 'CANCELLED' },
  });
  if (cancelled.count > 0) invalidatePublicTicketRemainingCounts();
  return cancelled;
}

function isStripeIdempotencyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    type?: unknown;
    rawType?: unknown;
    raw?: { type?: unknown };
  };
  return (
    candidate.type === 'StripeIdempotencyError' ||
    candidate.rawType === 'idempotency_error' ||
    candidate.raw?.type === 'idempotency_error'
  );
}

const checkoutQuerySchema = z.object({
  registrationId: z.string().min(1),
  eventSlug: z.string().min(1),
});

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const origin = requestUrl.origin;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || origin;
  try {
    const parsed = parseQuery(checkoutQuerySchema, request);
    if (parsed instanceof Response) {
      return errorResponse('ERR_REG_004');
    }
    const { registrationId, eventSlug } = parsed;
    const token = requestUrl.searchParams.get('token');
    const slugForRedirect = eventSlug;
    const fail = (code: ErrorCode, message?: string) =>
      NextResponse.redirect(
        `${appUrl}/events/${slugForRedirect}/register?error=${encodeURIComponent(
          formatErrorForUser(code, message)
        )}`
      );

    if (!process.env.STRIPE_SECRET_KEY) {
      return fail('ERR_PAY_001');
    }

    // Scope the lookup so unknown and cross-event registrations share the same denial.
    const registration = await prisma.registration.findUnique({
      where: { id: registrationId, event: { slug: eventSlug } },
      include: {
        event: true,
        ticketType: true,
        discountCode: true,
        ticketOrder: INVENTORY_RESERVATION_SELECT.ticketOrder,
      },
    });

    if (!registration) {
      return fail('ERR_REG_001', 'Registration not found. Please register again.');
    }

    // Use the persisted Event.demoMode flag to prevent demo registrations from opening Stripe Checkout
    // Sessions. Confirmed registrations may still reach their confirmation page after capability
    // validation.
    if (registration.event.demoMode === true) {
      if (registration.status === 'CONFIRMED') {
        if (
          !confirmationTokenProvesRegistration(token, eventSlug, registration.id, undefined, undefined, registration.transferCount)
        ) {
          return fail('ERR_REG_005');
        }
        return NextResponse.redirect(
          buildConfirmationUrl(eventSlug, registration.id, { baseUrl: appUrl, transferCount: registration.transferCount })
        );
      }
      return fail(
        'ERR_REG_002',
        'Mutations are not permitted in Demo Mode.'
      );
    }

    if (registration.status === 'PENDING' && registration.ticketOrderId) {
      return fail('ERR_REG_002', 'Use the invoice to pay for this registration.');
    }

    // Refuse native checkout when the event uses external ticketing.
    if (hasExternalTicketConfigured(registration.event.externalTicketUrl)) {
      const external = readExternalTicketUrl(registration.event.externalTicketUrl);
      if (external) {
        return NextResponse.redirect(external);
      }
      return fail(
        'ERR_REG_002',
        nativePaidCheckoutBlockedReason(registration.event.externalTicketUrl) ??
          'Native checkout is disabled for this event.'
      );
    }

    // Already paid/confirmed? Send straight to the confirmation page.
    if (registration.status === 'CONFIRMED') {
      if (!confirmationTokenProvesRegistration(token, eventSlug, registration.id, undefined, undefined, registration.transferCount)) {
        return fail('ERR_REG_005');
      }
      return NextResponse.redirect(
        buildConfirmationUrl(eventSlug, registration.id, { baseUrl: appUrl, transferCount: registration.transferCount })
      );
    }

    if (registration.status !== 'PENDING') {
      return fail(
        'ERR_REG_002',
        'This registration can no longer be paid. Please register again.'
      );
    }

    const now = new Date();
    if (!hasActiveInventoryReservation(registration, now)) {
      await cancelPendingRegistration(registration.id);
      return fail('ERR_REG_003');
    }

    if (registration.stripeCheckoutSessionId) {
      const existingSession = await stripe.checkout.sessions.retrieve(
        registration.stripeCheckoutSessionId
      );
      if (existingSession.status === 'open' && existingSession.url) {
        return NextResponse.redirect(existingSession.url);
      }
      if (
        existingSession.status === 'complete' &&
        existingSession.payment_status === 'paid'
      ) {
        if (
          !confirmationTokenProvesRegistration(token, eventSlug, registration.id, undefined, undefined, registration.transferCount)
        ) {
          return fail('ERR_REG_005');
        }
        return NextResponse.redirect(
          buildConfirmationUrl(eventSlug, registration.id, { baseUrl: appUrl, transferCount: registration.transferCount })
        );
      }

      await cancelPendingRegistration(registration.id);
      return fail(
        'ERR_REG_002',
        'Your checkout session expired. Please register again.'
      );
    }

    // Apply the shared discount rounding rule so the charged unit_amount exactly matches the quote and
    // receipt.
    const finalPrice = applyDiscountCents(
      registration.ticketType.price,
      registration.discountCode
    );

    const checkoutExpiresAt = checkoutExpiresAtFromReservation(
      effectiveInventoryExpiresAt(registration)
    );
    if (checkoutExpiresAt.getTime() < now.getTime() + STRIPE_MINIMUM_EXPIRY_MS) {
      await cancelPendingRegistration(registration.id);
      return fail('ERR_REG_003');
    }

    // First attempt uses a stable idempotency key so a true concurrent
    // double-fire collapses to one session. A burned key (params changed
    // after a failed attempt) is recovered below with a single retry.
    const stableIdempotencyKey = `conference-os-registration-${registration.id}`;
    const sessionParams = {
      allowed_payment_method_types: ['card'],
      mode: 'payment',
      customer_email: registration.email,
      // Enable Stripe Tax calculation; each organizer must register the applicable jurisdictions before
      // going live.
      automatic_tax: { enabled: true },
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: registration.ticketType.name,
              description: registration.ticketType.description || undefined,
              tax_code: EVENT_TICKET_TAX_CODE,
            },
            unit_amount: finalPrice,
            tax_behavior: 'exclusive' as const,
          },
          quantity: 1,
        },
      ],
      metadata: {
        registrationId: registration.id,
        eventId: registration.eventId,
      },
      payment_intent_data: {
        // TODO: Supply a custom statement descriptor from Organization.statementDescriptor, which
        // exists but is not yet wired into payment_intent_data.
        metadata: {
          registrationId: registration.id,
          eventId: registration.eventId,
        },
      },
      expires_at: Math.floor(checkoutExpiresAt.getTime() / 1000),
      success_url: buildConfirmationUrl(eventSlug, registration.id, {
        baseUrl: appUrl,
        transferCount: registration.transferCount,
      }),
      cancel_url: `${appUrl}/events/${eventSlug}/register?error=${encodeURIComponent('Checkout was cancelled. Your spot stays held until the checkout timer expires.')}`,
    } satisfies Stripe.Checkout.SessionCreateParams;
    let session;
    try {
      session = await stripe.checkout.sessions.create(sessionParams, {
        idempotencyKey: stableIdempotencyKey,
      });
    } catch (error) {
      if (!isStripeIdempotencyError(error)) throw error;
      const latest = await prisma.registration.findUnique({
        where: { id: registration.id },
        select: { stripeCheckoutSessionId: true },
      });
      if (latest?.stripeCheckoutSessionId) {
        const existingSession = await stripe.checkout.sessions.retrieve(
          latest.stripeCheckoutSessionId
        );
        if (existingSession.status === 'open' && existingSession.url) {
          return NextResponse.redirect(existingSession.url);
        }
        if (
          existingSession.status === 'complete' &&
          existingSession.payment_status === 'paid'
        ) {
          if (
            !confirmationTokenProvesRegistration(token, eventSlug, registration.id, undefined, undefined, registration.transferCount)
          ) {
            return fail('ERR_REG_005');
          }
          return NextResponse.redirect(
            buildConfirmationUrl(eventSlug, registration.id, {
              baseUrl: appUrl,
              transferCount: registration.transferCount,
            })
          );
        }
        await cancelPendingRegistration(registration.id);
        return fail(
          'ERR_REG_002',
          'Your checkout session expired. Please register again.'
        );
      }
      session = await stripe.checkout.sessions.create(sessionParams, {
        idempotencyKey: `${stableIdempotencyKey}-r${Date.now()}`,
      });
    }

    if (!session.url) {
      return fail(
        'ERR_PAY_007',
        'Could not start checkout. Please try again.'
      );
    }

    const linked = await prisma.registration.updateMany({
      where: {
        id: registration.id,
        status: 'PENDING',
        OR: [
          { stripeCheckoutSessionId: null },
          { stripeCheckoutSessionId: session.id },
        ],
      },
      data: { stripeCheckoutSessionId: session.id },
    });
    if (linked.count !== 1) {
      await stripe.checkout.sessions.expire(session.id).catch(() => null);
      return fail(
        'ERR_REG_002',
        'This registration changed while checkout was opening. Please register again.'
      );
    }

    return NextResponse.redirect(session.url);
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error('Checkout error', error, { code: 'ERR_PAY_007' });
    const eventSlug =
      new URL(request.url).searchParams.get('eventSlug') || '';
    return NextResponse.redirect(
      `${appUrl}/events/${eventSlug}/register?error=${encodeURIComponent(
        formatErrorForUser(
          'ERR_PAY_007',
          'Could not start checkout. Please try again or contact the organizers.'
        )
      )}`
    );
  }
}
