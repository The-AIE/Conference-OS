'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';
import { DiscountCode, Registration } from '@prisma/client';
import { nanoid } from 'nanoid';

interface ValidateDiscountCodeInput {
  eventId: string;
  code: string;
}

interface CreateRegistrationInput {
  eventId: string;
  ticketTypeId: string;
  discountCodeId?: string;
  firstName: string;
  lastName: string;
  email: string;
}

export async function validateDiscountCode(
  input: ValidateDiscountCodeInput
): Promise<{ data?: DiscountCode; error?: string }> {
  try {
    const discountCode = await prisma.discountCode.findUnique({
      where: {
        code: input.code.toUpperCase(),
      },
      include: {
        _count: {
          select: { registrations: true },
        },
      },
    });

    if (!discountCode) {
      return { error: 'Discount code not found' };
    }

    if (discountCode.expiresAt && discountCode.expiresAt < new Date()) {
      return { error: 'This discount code has expired' };
    }

    if (
      discountCode.maxUses &&
      discountCode._count.registrations >= discountCode.maxUses
    ) {
      return { error: 'This discount code has reached its usage limit' };
    }

    return { data: discountCode };
  } catch (error) {
    console.error('Error validating discount code:', error);
    return { error: 'Failed to validate discount code' };
  }
}

export async function createRegistration(
  input: CreateRegistrationInput
): Promise<{ data?: Registration; error?: string }> {
  try {
    // Verify ticket type exists and has availability
    const ticketType = await prisma.ticketType.findUnique({
      where: { id: input.ticketTypeId },
      include: { registrations: true },
    });

    if (!ticketType) {
      return { error: 'Ticket type not found' };
    }

    const sold = ticketType.registrations.length;
    if (sold >= ticketType.quantity) {
      return { error: 'This ticket type is sold out' };
    }

    // Verify discount code if provided
    if (input.discountCodeId) {
      const discountCode = await prisma.discountCode.findUnique({
        where: { id: input.discountCodeId },
        include: {
          _count: {
            select: { registrations: true },
          },
        },
      });

      if (!discountCode) {
        return { error: 'Discount code not found' };
      }

      if (discountCode.expiresAt && discountCode.expiresAt < new Date()) {
        return { error: 'This discount code has expired' };
      }

      if (
        discountCode.maxUses &&
        discountCode._count.registrations >= discountCode.maxUses
      ) {
        return { error: 'This discount code has reached its usage limit' };
      }
    }

    // Verify event exists and ticket sales are open
    const event = await prisma.event.findUnique({
      where: { id: input.eventId },
    });

    if (!event) {
      return { error: 'Event not found' };
    }

    if (!event.ticketSaleOpen) {
      return { error: 'Ticket sales are not open for this event' };
    }

    // Compute final price (after discount) to decide payment flow
    let finalPrice = ticketType.price;
    if (input.discountCodeId) {
      const dc = await prisma.discountCode.findUnique({
        where: { id: input.discountCodeId },
      });
      if (dc?.discountPercent) {
        finalPrice = Math.floor(finalPrice - (finalPrice * dc.discountPercent) / 100);
      } else if (dc?.discountAmount) {
        finalPrice = Math.max(0, finalPrice - dc.discountAmount);
      }
    }

    // Free tickets are confirmed immediately; paid tickets stay PENDING
    // until the Stripe webhook confirms payment.
    const registration = await prisma.registration.create({
      data: {
        eventId: input.eventId,
        ticketTypeId: input.ticketTypeId,
        discountCodeId: input.discountCodeId,
        firstName: input.firstName,
        lastName: input.lastName,
        email: input.email,
        clerkUserId: `anon_${nanoid()}`,
        status: finalPrice === 0 ? 'CONFIRMED' : 'PENDING',
      },
    });

    return { data: registration };
  } catch (error) {
    console.error('Error creating registration:', error);
    return { error: 'Failed to create registration' };
  }
}

export async function confirmRegistration(
  registrationId: string,
  stripePaymentId: string
): Promise<{ data?: Registration; error?: string }> {
  try {
    const registration = await prisma.registration.update({
      where: { id: registrationId },
      data: {
        status: 'CONFIRMED',
        stripePaymentId,
      },
    });

    return { data: registration };
  } catch (error) {
    console.error('Error confirming registration:', error);
    return { error: 'Failed to confirm registration' };
  }
}
