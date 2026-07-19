'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import type { Prisma, RegistrationStatus } from '@prisma/client';
import {
  cleanupExpiredPendingRegistrations,
  getTicketInventoryCounts,
} from '@/app/(public)/events/[eventSlug]/register/inventory';

interface CreateTicketTypeInput {
  eventId: string;
  name: string;
  description?: string;
  price: number;
  quantity: number;
  isVirtual: boolean;
  isVendor?: boolean;
  saleStartsAt?: Date;
  saleEndsAt?: Date;
}

interface UpdateTicketTypeInput {
  id: string;
  name?: string;
  description?: string;
  price?: number;
  quantity?: number;
  isVirtual?: boolean;
  isVendor?: boolean;
  saleStartsAt?: Date | null;
  saleEndsAt?: Date | null;
}

interface CreateDiscountCodeInput {
  eventId: string;
  code: string;
  discountPercent?: number;
  discountAmount?: number;
  maxUses?: number;
  expiresAt?: Date;
}

export async function createTicketType(input: CreateTicketTypeInput) {
  try {
    await requireAdmin();

    if (!input.name || input.name.trim().length === 0) {
      return { error: 'Ticket type name is required' };
    }

    if (input.price < 0) {
      return { error: 'Price cannot be negative' };
    }

    if (input.quantity < 0) {
      return { error: 'Quantity cannot be negative' };
    }

    const ticketType = await prisma.ticketType.create({
      data: {
        eventId: input.eventId,
        name: input.name.trim(),
        description: input.description?.trim(),
        price: input.price,
        quantity: input.quantity,
        isVirtual: input.isVirtual,
        isVendor: input.isVendor,
        saleStartsAt: input.saleStartsAt,
        saleEndsAt: input.saleEndsAt,
      },
    });

    revalidatePath(`/organizer/events/${input.eventId}/tickets`);
    return { data: ticketType };
  } catch (error) {
    console.error('Error creating ticket type:', error);
    return { error: 'Failed to create ticket type' };
  }
}

export async function updateTicketType(input: UpdateTicketTypeInput) {
  try {
    await requireAdmin();

    if (input.name !== undefined && input.name.trim().length === 0) {
      return { error: 'Ticket type name cannot be empty' };
    }

    if (input.price !== undefined && input.price < 0) {
      return { error: 'Price cannot be negative' };
    }

    if (input.quantity !== undefined && input.quantity < 0) {
      return { error: 'Quantity cannot be negative' };
    }

    const ticketType = await prisma.ticketType.findUnique({
      where: { id: input.id },
    });

    if (!ticketType) {
      return { error: 'Ticket type not found' };
    }

    const inventory = await getTicketInventoryCounts([ticketType], {
      eventId: ticketType.eventId,
    });
    const occupied = inventory.get(ticketType.id)?.occupied ?? 0;
    if (input.quantity !== undefined && input.quantity < occupied) {
      return {
        error: `Cannot reduce quantity below ${occupied} sold or reserved tickets`,
      };
    }

    const updated = await prisma.ticketType.update({
      where: { id: input.id },
      data: {
        name: input.name !== undefined ? input.name.trim() : undefined,
        description:
          input.description !== undefined
            ? input.description.trim() || null
            : undefined,
        price: input.price,
        quantity: input.quantity,
        isVirtual: input.isVirtual,
        isVendor: input.isVendor,
        saleStartsAt: input.saleStartsAt,
        saleEndsAt: input.saleEndsAt,
      },
    });

    revalidatePath(`/organizer/events/${ticketType.eventId}/tickets`);
    return { data: updated };
  } catch (error) {
    console.error('Error updating ticket type:', error);
    return { error: 'Failed to update ticket type' };
  }
}

export async function deleteTicketType(ticketTypeId: string) {
  try {
    await requireAdmin();

    const ticketType = await prisma.ticketType.findUnique({
      where: { id: ticketTypeId },
      include: { registrations: true },
    });

    if (!ticketType) {
      return { error: 'Ticket type not found' };
    }

    if (ticketType.registrations.length > 0) {
      return {
        error: 'Cannot delete ticket type with existing registrations',
      };
    }

    await prisma.ticketType.delete({
      where: { id: ticketTypeId },
    });

    revalidatePath(`/organizer/events/${ticketType.eventId}/tickets`);
    return { success: true };
  } catch (error) {
    console.error('Error deleting ticket type:', error);
    return { error: 'Failed to delete ticket type' };
  }
}

export async function createDiscountCode(input: CreateDiscountCodeInput) {
  try {
    await requireAdmin();

    if (!input.code || input.code.trim().length === 0) {
      return { error: 'Discount code is required' };
    }

    if (
      input.discountPercent === undefined &&
      input.discountAmount === undefined
    ) {
      return { error: 'Either discount percent or amount is required' };
    }

    if (
      input.discountPercent !== undefined &&
      input.discountAmount !== undefined
    ) {
      return { error: 'Cannot specify both discount percent and amount' };
    }

    if (input.discountPercent !== undefined) {
      if (input.discountPercent < 0 || input.discountPercent > 100) {
        return { error: 'Discount percent must be between 0 and 100' };
      }
    }

    if (input.discountAmount !== undefined && input.discountAmount < 0) {
      return { error: 'Discount amount cannot be negative' };
    }

    const existingCode = await prisma.discountCode.findUnique({
      where: {
        code: input.code.toUpperCase(),
      },
    });

    if (existingCode) {
      return { error: 'Discount code already exists for this event' };
    }

    const discountCode = await prisma.discountCode.create({
      data: {
        eventId: input.eventId,
        code: input.code.toUpperCase(),
        discountPercent: input.discountPercent,
        discountAmount: input.discountAmount,
        maxUses: input.maxUses,
        expiresAt: input.expiresAt,
      },
    });

    revalidatePath(`/organizer/events/${input.eventId}/tickets`);
    return { data: discountCode };
  } catch (error) {
    console.error('Error creating discount code:', error);
    return { error: 'Failed to create discount code' };
  }
}

export async function deleteDiscountCode(discountCodeId: string) {
  try {
    await requireAdmin();

    const discountCode = await prisma.discountCode.findUnique({
      where: { id: discountCodeId },
    });

    if (!discountCode) {
      return { error: 'Discount code not found' };
    }

    await prisma.discountCode.delete({
      where: { id: discountCodeId },
    });

    revalidatePath(`/organizer/events/${discountCode.eventId}/tickets`);
    return { success: true };
  } catch (error) {
    console.error('Error deleting discount code:', error);
    return { error: 'Failed to delete discount code' };
  }
}

export async function listRegistrations(
  eventId: string,
  options?: {
    search?: string;
    ticketTypeId?: string;
    status?: string;
  }
) {
  try {
    await requireAdmin();

    await cleanupExpiredPendingRegistrations({ eventId });

    const where: Prisma.RegistrationWhereInput = { event: { id: eventId } };

    if (options?.search) {
      where.OR = [
        { firstName: { contains: options.search, mode: 'insensitive' } },
        { lastName: { contains: options.search, mode: 'insensitive' } },
        { email: { contains: options.search, mode: 'insensitive' } },
      ];
    }

    if (options?.ticketTypeId) {
      where.ticketTypeId = options.ticketTypeId;
    }

    if (options?.status) {
      where.status = options.status as RegistrationStatus;
    }

    const registrations = await prisma.registration.findMany({
      where,
      include: {
        ticketType: true,
        discountCode: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    return { data: registrations };
  } catch (error) {
    console.error('Error listing registrations:', error);
    return { error: 'Failed to list registrations' };
  }
}

export async function cancelRegistration(registrationId: string) {
  try {
    await requireAdmin();

    const registration = await prisma.registration.findUnique({
      where: { id: registrationId },
    });

    if (!registration) {
      return { error: 'Registration not found' };
    }

    const updated = await prisma.registration.update({
      where: { id: registrationId },
      data: {
        status: 'CANCELLED',
      },
      include: {
        ticketType: true,
        discountCode: true,
      },
    });

    revalidatePath(`/organizer/events/${registration.eventId}/tickets`);
    return { data: updated };
  } catch (error) {
    console.error('Error cancelling registration:', error);
    return { error: 'Failed to cancel registration' };
  }
}
