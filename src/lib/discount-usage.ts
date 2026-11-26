/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Discount-code cap (#410).
 *
 * Rule: each occupying registration linked to the code counts as one use.
 * Occupancy is the ticket-capacity predicate (`occupyingInventoryWhere`):
 * GROUP_RESERVED, CONFIRMED, CHECKED_IN, DISPUTED, and unexpired PENDING.
 * Cancelled rows and expired PENDING holds do not count. A single
 * registration consumes 1. A group order consumes one use per seat because
 * each seat is its own occupying registration with this `discountCodeId`.
 * Reject when `occupied + seats > maxUses` for a positive integer cap.
 *
 * `maxUses == null` means the organizer did not set a cap. A non-null cap
 * that is not a positive integer is rejected (fail closed): a limit that
 * cannot be applied must not be treated as unlimited.
 *
 * Call this inside the same serializable transaction that inserts the
 * registration or group order, before that insert. A read outside the
 * transaction is only a fast rejection; it is not the cap.
 */
import type { Prisma } from '@prisma/client';
import { occupyingInventoryWhere } from '@/app/(public)/events/[eventSlug]/register/inventory-core';

export type DiscountNotUsableCode = 'NOT_FOUND' | 'EXPIRED' | 'USAGE_LIMIT';

export class DiscountNotUsableError extends Error {
  readonly code: DiscountNotUsableCode;

  constructor(code: DiscountNotUsableCode, message: string) {
    super(message);
    this.name = 'DiscountNotUsableError';
    this.code = code;
  }
}

export interface UsableDiscount {
  id: string;
  code: string;
  eventId: string;
  discountPercent: number | null;
  discountAmount: number | null;
  maxUses: number | null;
  expiresAt: Date | null;
}

export interface AssertDiscountUsableInput {
  eventId: string;
  /** Registration paths pass the id returned by validateDiscountCode. */
  discountCodeId?: string | null;
  /** Group orders pass the free-text code. Uppercased here. */
  code?: string | null;
  /**
   * Occupying registrations this transaction will insert.
   * Single registration and invoice: 1. Group order: quantity.
   * Omitted means 1. Any other value fails closed.
   */
  seats?: number;
  now?: Date;
}

type DiscountRow = UsableDiscount;

export type DiscountUsageClient = {
  discountCode: {
    findFirst(
      args: Prisma.DiscountCodeFindFirstArgs,
    ): Promise<DiscountRow | null>;
  };
  registration: {
    count(args: Prisma.RegistrationCountArgs): Promise<number>;
  };
};

const NOT_FOUND_MESSAGE = 'Discount code not found';
const EXPIRED_MESSAGE = 'This discount code has expired';
const SINGLE_LIMIT_MESSAGE = 'This discount code has reached its usage limit';
const MULTI_LIMIT_MESSAGE = 'Discount code does not have enough uses remaining';

function usageLimitMessage(seats: number): string {
  return seats === 1 ? SINGLE_LIMIT_MESSAGE : MULTI_LIMIT_MESSAGE;
}

function fail(code: DiscountNotUsableCode, message: string): never {
  throw new DiscountNotUsableError(code, message);
}

/**
 * No discount was requested. Callers that require a code treat null as
 * not found. A blank id and a blank code are "no code", not a lookup.
 */
export async function assertDiscountUsable(
  tx: DiscountUsageClient,
  input: AssertDiscountUsableInput,
): Promise<UsableDiscount | null> {
  const id = typeof input.discountCodeId === 'string' ? input.discountCodeId.trim() : '';
  const rawCode = typeof input.code === 'string' ? input.code.trim() : '';
  const code = rawCode ? rawCode.toUpperCase() : '';
  if (!id && !code) return null;

  const seats = input.seats ?? 1;
  if (!Number.isInteger(seats) || seats < 1) {
    fail('USAGE_LIMIT', MULTI_LIMIT_MESSAGE);
  }

  const now = input.now ?? new Date();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    fail('EXPIRED', EXPIRED_MESSAGE);
  }

  if (typeof input.eventId !== 'string' || input.eventId.trim() === '') {
    fail('NOT_FOUND', NOT_FOUND_MESSAGE);
  }
  const eventId = input.eventId;

  // Lookup errors propagate. Catching them and returning a discount would
  // treat "cannot evaluate" as "usable".
  const discount = await tx.discountCode.findFirst({
    where: id ? { id, eventId } : { code, eventId },
    select: {
      id: true,
      eventId: true,
      code: true,
      discountPercent: true,
      discountAmount: true,
      maxUses: true,
      expiresAt: true,
    },
  });

  if (!discount || discount.eventId !== eventId) {
    fail('NOT_FOUND', NOT_FOUND_MESSAGE);
  }
  if (id && discount.id !== id) {
    fail('NOT_FOUND', NOT_FOUND_MESSAGE);
  }
  if (code && discount.code.toUpperCase() !== code) {
    fail('NOT_FOUND', NOT_FOUND_MESSAGE);
  }

  if (discount.expiresAt != null) {
    const expiry = discount.expiresAt instanceof Date ? discount.expiresAt.getTime() : Number.NaN;
    if (!Number.isFinite(expiry) || expiry < now.getTime()) {
      fail('EXPIRED', EXPIRED_MESSAGE);
    }
  }

  // Null is the schema's "organizer did not set a cap". Anything else that
  // is not a positive integer cannot be evaluated as a limit, so it fails.
  if (discount.maxUses == null) {
    return discount;
  }
  if (!Number.isInteger(discount.maxUses) || discount.maxUses < 1) {
    fail('USAGE_LIMIT', usageLimitMessage(seats));
  }

  // Count errors propagate for the same reason as lookup errors.
  const occupied = await tx.registration.count({
    where: {
      discountCodeId: discount.id,
      ...occupyingInventoryWhere({}, now),
    },
  });
  if (typeof occupied !== 'number' || !Number.isInteger(occupied) || occupied < 0) {
    fail('USAGE_LIMIT', usageLimitMessage(seats));
  }
  if (occupied + seats > discount.maxUses) {
    fail('USAGE_LIMIT', usageLimitMessage(seats));
  }

  return discount;
}
