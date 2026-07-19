'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { getCurrentUser } from '@/lib/auth';
import { snapshotRegistrationIdentity } from '@/lib/person-avatar';
import { parseRegistrationSmsPreferences } from '@/lib/registration-contact';
import { DiscountCode, Registration } from '@prisma/client';
import {
  createRegistrationWithInventory,
  occupyingInventoryWhere,
  TicketInventoryError,
} from './inventory';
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
  phone?: string;
  smsConsent?: boolean;
}

export async function validateDiscountCode(
  input: ValidateDiscountCodeInput
): Promise<{ data?: DiscountCode; error?: string }> {
  try {
    const discountCode = await prisma.discountCode.findFirst({
      where: {
        code: input.code.toUpperCase(),
        eventId: input.eventId,
      },
      include: {
        _count: {
          select: {
            registrations: {
              where: occupyingInventoryWhere({}, new Date()),
            },
          },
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
    const firstName = input.firstName?.trim();
    const lastName = input.lastName?.trim();
    const email = input.email?.trim().toLowerCase();
    if (!firstName || !lastName || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { error: 'Enter a valid name and email address' };
    }

    const smsPreferences = parseRegistrationSmsPreferences(
      input.phone,
      input.smsConsent
    );
    if (!smsPreferences.ok) {
      return { error: smsPreferences.error };
    }

    // Read pricing here for the payment decision. Capacity is checked again
    // atomically inside createRegistrationWithInventory.
    const ticketType = await prisma.ticketType.findFirst({
      where: { id: input.ticketTypeId, eventId: input.eventId },
      select: { price: true },
    });

    if (!ticketType) {
      return { error: 'Ticket type not found' };
    }

    // Verify discount code if provided
    let discountCode:
      | (DiscountCode & { _count: { registrations: number } })
      | null = null;
    if (input.discountCodeId) {
      discountCode = await prisma.discountCode.findFirst({
        where: { id: input.discountCodeId, eventId: input.eventId },
        include: {
          _count: {
            select: {
              registrations: {
                where: occupyingInventoryWhere({}, new Date()),
              },
            },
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

    // Compute final price (after discount) to decide payment flow
    let finalPrice = ticketType.price;
    if (discountCode?.discountPercent) {
      finalPrice = Math.floor(
        finalPrice - (finalPrice * discountCode.discountPercent) / 100
      );
    } else if (discountCode?.discountAmount) {
      finalPrice = Math.max(0, finalPrice - discountCode.discountAmount);
    }

    // Free tickets are confirmed immediately; paid tickets stay PENDING
    // until the Stripe webhook confirms payment.
    const currentUser = await getCurrentUser().catch(() => null);
    const identity = snapshotRegistrationIdentity(
      currentUser,
      `anon_${nanoid()}`
    );
    let registration: Registration;
    try {
      registration = await createRegistrationWithInventory({
        requireTicketSalesOpen: true,
        data: {
          eventId: input.eventId,
          ticketTypeId: input.ticketTypeId,
          discountCodeId: input.discountCodeId,
          firstName,
          lastName,
          email,
          ...smsPreferences.value,
          ...identity,
          status: finalPrice === 0 ? 'CONFIRMED' : 'PENDING',
        },
      });
    } catch (error) {
      if (error instanceof TicketInventoryError) {
        return { error: error.message };
      }
      throw error;
    }

    return { data: registration };
  } catch (error) {
    console.error('Error creating registration:', error);
    return { error: 'Failed to create registration' };
  }
}
