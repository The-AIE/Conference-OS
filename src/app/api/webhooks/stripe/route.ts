/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';

export async function POST(request: NextRequest) {
  try {
    const body = await request.text();
    const signature = request.headers.get('stripe-signature');

    if (!signature) {
      return NextResponse.json(
        { error: 'Missing stripe-signature header' },
        { status: 400 }
      );
    }

    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      console.error('STRIPE_WEBHOOK_SECRET is not configured');
      return NextResponse.json(
        { error: 'Webhook secret not configured' },
        { status: 500 }
      );
    }

    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
    } catch (err) {
      console.error('Webhook signature verification failed:', err);
      return NextResponse.json(
        { error: 'Invalid signature' },
        { status: 400 }
      );
    }

    // Handle checkout.session.completed event
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;

      if (!session.metadata?.registrationId) {
        console.error('Missing registrationId in session metadata');
        return NextResponse.json(
          { error: 'Missing registrationId in session metadata' },
          { status: 400 }
        );
      }

      // Verify payment status
      if (session.payment_status !== 'paid') {
        console.warn(
          `Payment not completed for session ${session.id}, status: ${session.payment_status}`
        );
        return NextResponse.json(
          { error: 'Payment not completed' },
          { status: 400 }
        );
      }

      // Update registration status to CONFIRMED
      try {
        const registration = await prisma.registration.update({
          where: { id: session.metadata.registrationId },
          data: {
            status: 'CONFIRMED',
            stripePaymentId: session.payment_intent as string,
          },
        });

        console.log(`Registration ${registration.id} confirmed with payment`);
      } catch (error) {
        console.error('Failed to update registration:', error);
        return NextResponse.json(
          { error: 'Failed to update registration' },
          { status: 500 }
        );
      }
    }

    // Handle payment_intent.payment_failed event
    if (event.type === 'payment_intent.payment_failed') {
      const paymentIntent = event.data.object as Stripe.PaymentIntent;

      if (!paymentIntent.metadata?.registrationId) {
        console.warn('Missing registrationId in payment intent metadata');
        return NextResponse.json({ received: true });
      }

      // Update registration status to PENDING (payment failed, allowing for retry)
      try {
        await prisma.registration.update({
          where: { id: paymentIntent.metadata.registrationId },
          data: {
            status: 'PENDING',
          },
        });

        console.log(
          `Registration ${paymentIntent.metadata.registrationId} marked as failed`
        );
      } catch (error) {
        console.error('Failed to update registration status:', error);
      }
    }

    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('Webhook handler error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
