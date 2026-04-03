import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const registrationId = searchParams.get('registrationId');
    const eventSlug = searchParams.get('eventSlug');

    if (!registrationId || !eventSlug) {
      return NextResponse.json(
        { error: 'Missing required parameters' },
        { status: 400 }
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
      return NextResponse.json(
        { error: 'Registration not found' },
        { status: 404 }
      );
    }

    if (registration.event.slug !== eventSlug) {
      return NextResponse.json(
        { error: 'Event slug mismatch' },
        { status: 400 }
      );
    }

    // Verify registration is in PENDING status
    if (registration.status !== 'PENDING') {
      return NextResponse.json(
        { error: 'Registration is not in pending status' },
        { status: 400 }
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
      success_url: `${process.env.NEXT_PUBLIC_APP_URL}/${eventSlug}/confirmation?sessionId={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.NEXT_PUBLIC_APP_URL}/${eventSlug}/register`,
    });

    if (!session.url) {
      return NextResponse.json(
        { error: 'Failed to create checkout session' },
        { status: 500 }
      );
    }

    return NextResponse.redirect(session.url);
  } catch (error) {
    console.error('Checkout error:', error);
    return NextResponse.json(
      { error: 'Failed to initiate checkout' },
      { status: 500 }
    );
  }
}
