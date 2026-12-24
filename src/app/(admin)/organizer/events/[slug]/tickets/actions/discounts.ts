'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "@/lib/db";
import { requireEventPermission, requireSiteAdmin } from "@/lib/event-permission";
import { normalizeDiscountCodeParam } from "@/lib/partner-discount-code";
import { log, revalidateEventTickets } from "./_shared";

interface CreateDiscountCodeInput {
  eventId: string;
  code: string;
  discountPercent?: number;
  discountAmount?: number;
  maxUses?: number;
  expiresAt?: Date;
}

export async function createDiscountCode(input: CreateDiscountCodeInput) {
  try {
    const actorId = await requireEventPermission('event:manage', { eventId: input.eventId });

    if (!input.code || input.code.trim().length === 0) {
      return { error: 'Discount code is required' };
    }

    const normalizedCode = normalizeDiscountCodeParam(input.code);
    if (!normalizedCode) {
      return { error: 'Use letters, numbers, dashes, or underscores (64 max).' };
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
        code: normalizedCode,
      },
    });

    if (existingCode) {
      return { error: 'Discount code already exists for this event' };
    }

    const discountCode = await prisma.discountCode.create({
      data: {
        eventId: input.eventId,
        code: normalizedCode,
        discountPercent: input.discountPercent,
        discountAmount: input.discountAmount,
        maxUses: input.maxUses,
        expiresAt: input.expiresAt,
      },
    });

    await prisma.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId,
        action: 'discount_code.create',
        entityType: 'DiscountCode',
        entityId: discountCode.id,
        diff: {
          eventId: discountCode.eventId,
          code: discountCode.code,
          discountPercent: discountCode.discountPercent,
          discountAmount: discountCode.discountAmount,
          maxUses: discountCode.maxUses,
          expiresAt: discountCode.expiresAt?.toISOString() ?? null,
        },
      },
    });

    await revalidateEventTickets(input.eventId);
    return { data: discountCode };
  } catch (error) {
    log.error('Error creating discount code:', error);
    return { error: 'Failed to create discount code' };
  }
}

export async function deleteDiscountCode(discountCodeId: string) {
  try {
    const actorId = await requireSiteAdmin();

    const discountCode = await prisma.discountCode.findUnique({
      where: { id: discountCodeId },
    });

    if (!discountCode) {
      return { error: 'Discount code not found' };
    }

    await prisma.discountCode.delete({
      where: { id: discountCodeId },
    });

    await prisma.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId,
        action: 'discount_code.delete',
        entityType: 'DiscountCode',
        entityId: discountCodeId,
        diff: {
          eventId: discountCode.eventId,
          code: discountCode.code,
          discountPercent: discountCode.discountPercent,
          discountAmount: discountCode.discountAmount,
          maxUses: discountCode.maxUses,
          uses: discountCode.uses,
        },
      },
    });

    await revalidateEventTickets(discountCode.eventId);
    return { success: true };
  } catch (error) {
    log.error('Error deleting discount code:', error);
    return { error: 'Failed to delete discount code' };
  }
}
