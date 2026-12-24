/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { DiscountCode } from '@prisma/client';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { assertDiscountUsable, DiscountNotUsableError } from '@/lib/discount-usage';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { settleWithin } from '@/lib/settle-within';

const log = createLogger('register/actions');

export type ValidateDiscountCodeResult = {
  data?: Pick<DiscountCode, 'id' | 'discountPercent' | 'discountAmount'>;
  error?: string;
};

const VALIDATE_DISCOUNT_DEADLINE_MS = 8_000;
const VALIDATE_DISCOUNT_TIMEOUT_ERROR =
  "We couldn't check that code. Try again, or register without it.";

export async function runValidateDiscountCode(input: {
  eventId: string;
  code: string;
}): Promise<ValidateDiscountCodeResult> {
  return settleWithin(
    (signal) => checkDiscountCode(input, signal),
    VALIDATE_DISCOUNT_DEADLINE_MS,
    { error: VALIDATE_DISCOUNT_TIMEOUT_ERROR },
    {
      onTimeout: () =>
        log.warn('validateDiscountCode timed out', {
          eventId: input.eventId,
          deadlineMs: VALIDATE_DISCOUNT_DEADLINE_MS,
        }),
    }
  );
}

async function checkDiscountCode(
  input: { eventId: string; code: string },
  signal: AbortSignal
): Promise<ValidateDiscountCodeResult> {
  const rl = await assertPublicActionRateLimit(
    'public:register-validate-discount',
    'publicBurst'
  );
  if (!rl.ok) return { error: rl.error };
  if (signal.aborted) return { error: VALIDATE_DISCOUNT_TIMEOUT_ERROR };

  try {
    const discountCode = await assertDiscountUsable(prisma, {
      eventId: input.eventId,
      code: input.code,
      seats: 1,
    });
    if (!discountCode) {
      return { error: 'Discount code not found' };
    }
    return {
      data: {
        id: discountCode.id,
        discountPercent: discountCode.discountPercent,
        discountAmount: discountCode.discountAmount,
      },
    };
  } catch (error) {
    if (error instanceof DiscountNotUsableError) {
      return { error: error.message };
    }
    log.error('Error validating discount code:', error);
    return { error: 'Failed to validate discount code' };
  }
}
