/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isNextControlFlowError, parseQuery } from '@/lib/api-validation';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';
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
import { buildConfirmationUrl } from '@/lib/confirmation-token';

const log = createLogger('checkout');
const STRIPE_MINIMUM_EXPIRY_MS = 30 * 60 * 1000;

const checkoutQuerySchema = z.object({
  registrationId: z.string().min(1),
  eventSlug: z.string().min(1),
});

export async function GET(request: NextRequest) {
  const origin = new URL(request.url).origin;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || origin;
  try {
    const parsed = parseQuery(checkoutQuerySchema, request);
    if (parsed instanceof Response) {
      return errorResponse('ERR_REG_004');
    }
    const { registrationId, eventSlug } = parsed;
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

    // Fetch registration with related data
    const registration = await prisma.registration.findUnique({
      where: { id: registrationId },
      include: {
        event: true,
        ticketType: true,
        discountCode: true,
      },
    });

    if (!registration) {
      return fail('ERR_REG_001', 'Registration not found. Please register again.');
    }

    if (registration.event.slug !== eventSlug) {
      return fail('ERR_REG_001', 'Registration does not match this event.');
    }

    // #1457: demoMode events must never open a Stripe Checkout Session.
    // Read the persisted Event.demoMode flag (already loaded with the
    // registration), not a client-supplied parameter. Already-confirmed
    // registrations still land on the confirmation page; pending demo
    // tickets are refused here.
    if (registration.event.demoMode === true) {
      if (registration.status === 'CONFIRMED') {
        return NextResponse.redirect(
          buildConfirmationUrl(eventSlug, registration.id, { baseUrl: appUrl })
        );
      }
      return fail(
        'ERR_REG_002',
        'Mutations are not permitted in Demo Mode.'
      );
    }

    // #784: refuse native Stripe checkout when third-party ticketing is on.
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
      return NextResponse.redirect(
        buildConfirmationUrl(eventSlug, registration.id, { baseUrl: appUrl })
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
      await prisma.registration.updateMany({
        where: { id: registration.id, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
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
        return NextResponse.redirect(
          buildConfirmationUrl(eventSlug, registration.id, { baseUrl: appUrl })
        );
      }

      await prisma.registration.updateMany({
        where: { id: registration.id, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      return fail(
        'ERR_REG_002',
        'Your checkout session expired. Please register again.'
      );
    }

    // Calculate final price with discount
    let finalPrice = registration.ticketType.price;
    if (registration.discountCode) {
      if (registration.discountCode.discountPercent) {
        const discountAmount = (finalPrice * registration.discountCode.discountPercent) / 100;
        finalPrice = Math.floor(finalPrice - discountAmount);
      } else if (registration.discountCode.discountAmount) {
        finalPrice = Math.max(0, finalPrice - registration.discountCode.discountAmount);
      }
    }

    const checkoutExpiresAt = checkoutExpiresAtFromReservation(
      effectiveInventoryExpiresAt(registration)
    );
    if (checkoutExpiresAt.getTime() < now.getTime() + STRIPE_MINIMUM_EXPIRY_MS) {
      await prisma.registration.updateMany({
        where: { id: registration.id, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      return fail('ERR_REG_003');
    }

    // A stable expiration and idempotency key make retries return the same
    // Checkout Session instead of opening a double-charge path.
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      mode: 'payment',
      customer_email: registration.email,
      // #20: Stripe Tax capability. Jurisdiction registration is a per-organizer
      // go-live action (same pattern as #92), not configured in application code.
      automatic_tax: { enabled: true },
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: registration.ticketType.name,
              description: registration.ticketType.description || undefined,
            },
            unit_amount: finalPrice,
          },
          quantity: 1,
        },
      ],
      metadata: {
        registrationId: registration.id,
        eventId: registration.eventId,
      },
      payment_intent_data: {
        // TODO(#20): set statement_descriptor from Organization.statementDescriptor once that field lands
        metadata: {
          registrationId: registration.id,
          eventId: registration.eventId,
        },
      },
      expires_at: Math.floor(checkoutExpiresAt.getTime() / 1000),
      success_url: buildConfirmationUrl(eventSlug, registration.id, {
        baseUrl: appUrl,
      }),
      cancel_url: `${appUrl}/events/${eventSlug}/register?error=${encodeURIComponent('Checkout was cancelled. Your spot stays held until the checkout timer expires.')}`,
    }, {
      idempotencyKey: `conference-os-registration-${registration.id}`,
    });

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
