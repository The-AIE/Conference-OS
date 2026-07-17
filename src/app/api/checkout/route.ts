/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';

export async function GET(request: NextRequest) {
  const origin = new URL(request.url).origin;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || origin;
  const { searchParams } = new URL(request.url);
  const slugForRedirect = searchParams.get('eventSlug') || '';
  const fail = (message: string) =>
    NextResponse.redirect(
      `${appUrl}/${slugForRedirect}/register?error=${encodeURIComponent(message)}`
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

    // Create Stripe checkout session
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
      success_url: `${appUrl}/events/${eventSlug}/confirmation?registrationId=${registration.id}`,
      cancel_url: `${appUrl}/events/${eventSlug}/register?error=${encodeURIComponent('Checkout was cancelled. Your spot is held — try again when ready.')}`,
    });

    if (!session.url) {
      return fail('Could not start checkout. Please try again.');
    }

    return NextResponse.redirect(session.url);
  } catch (error) {
    console.error('Checkout error:', error);
    return fail('Could not start checkout. Please try again or contact the organizers.');
  }
}
