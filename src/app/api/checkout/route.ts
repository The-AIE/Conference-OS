/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import {
  checkoutExpiresAtFromReservation,
  effectiveInventoryExpiresAt,
  hasActiveInventoryReservation,
} from '@/app/(public)/events/[eventSlug]/register/inventory';

const STRIPE_MINIMUM_EXPIRY_MS = 30 * 60 * 1000;

export async function GET(request: NextRequest) {
  const origin = new URL(request.url).origin;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || origin;
  const { searchParams } = new URL(request.url);
  const slugForRedirect = searchParams.get('eventSlug') || '';
  const fail = (message: string) =>
    NextResponse.redirect(
      `${appUrl}/events/${slugForRedirect}/register?error=${encodeURIComponent(message)}`
    );
  try {
    const registrationId = searchParams.get('registrationId');
    const eventSlug = searchParams.get('eventSlug');

    if (!registrationId || !eventSlug) {
      return NextResponse.json(
        { error: 'Missing required parameters' },
        { status: 400 }
      );
    }

    if (!process.env.STRIPE_SECRET_KEY) {
      return fail(
        'Online payment is not configured yet. Please contact the event organizers.'
      );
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
      return fail('Registration not found. Please register again.');
    }

    if (registration.event.slug !== eventSlug) {
      return fail('Registration does not match this event.');
    }

    // Already paid/confirmed? Send straight to the confirmation page.
    if (registration.status === 'CONFIRMED') {
      return NextResponse.redirect(
        `${appUrl}/events/${eventSlug}/confirmation?registrationId=${registration.id}`
      );
    }

    if (registration.status !== 'PENDING') {
      return fail('This registration can no longer be paid. Please register again.');
    }

    const now = new Date();
    if (!hasActiveInventoryReservation(registration, now)) {
      await prisma.registration.updateMany({
        where: { id: registration.id, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      return fail('Your reserved spot expired. Please register again.');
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
          `${appUrl}/events/${eventSlug}/confirmation?registrationId=${registration.id}`
        );
      }

      await prisma.registration.updateMany({
        where: { id: registration.id, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      return fail('Your checkout session expired. Please register again.');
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
      return fail('Your reserved spot expired. Please register again.');
    }

    // A stable expiration and idempotency key make retries return the same
    // Checkout Session instead of opening a double-charge path.
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      mode: 'payment',
      customer_email: registration.email,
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
        metadata: {
          registrationId: registration.id,
          eventId: registration.eventId,
        },
      },
      expires_at: Math.floor(checkoutExpiresAt.getTime() / 1000),
      success_url: `${appUrl}/events/${eventSlug}/confirmation?registrationId=${registration.id}`,
      cancel_url: `${appUrl}/events/${eventSlug}/register?error=${encodeURIComponent('Checkout was cancelled. Your spot stays held until the checkout timer expires.')}`,
    }, {
      idempotencyKey: `conference-os-registration-${registration.id}`,
    });

    if (!session.url) {
      return fail('Could not start checkout. Please try again.');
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
      return fail('This registration changed while checkout was opening. Please register again.');
    }

    return NextResponse.redirect(session.url);
  } catch (error) {
    console.error('Checkout error:', error);
    return fail('Could not start checkout. Please try again or contact the organizers.');
  }
}
