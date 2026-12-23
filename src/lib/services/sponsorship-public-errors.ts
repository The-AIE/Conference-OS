/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from '@prisma/client';
import { isPrismaSerializationConflict } from '@/lib/prisma-retry';
import { appError } from '@/lib/errors';
import {
  PARTNER_LINK_INVALID_MESSAGE,
  PartnerPassBudgetError,
} from '@/lib/partner-pass-budget';

/** Deliberate service rejections only; never classify by caught message or name. */
export const sponsorshipPublicError = {
  tierAssigned: (count: number) => appError('ERR_API_001', { message: `Cannot delete: ${count} sponsor(s) are on this level. Move them first.` }),
  boothAssigned: () => appError('ERR_API_001', { message: 'Cannot delete an assigned booth. Release it first.' }),
  existingBooth: (number: string) => appError('ERR_API_001', { message: `You already have booth ${number}. Release it before picking another.` }),
  boothAllowance: (sizes: string[]) => appError('ERR_API_001', { message: `Your level allows ${sizes.join(' or ')} booths only.` }),
  boothReserved: () => appError('ERR_API_001', { message: 'This booth is reserved for a different sponsorship level.' }),
  boothTaken: (number: string) => appError('ERR_API_001', { message: `Booth ${number} was just taken. Pick another.` }),
  addonUnavailable: () => appError('ERR_API_001', { message: 'This add-on is no longer available.' }),
  addonSoldOut: () => appError('ERR_API_001', { message: 'This add-on is sold out.' }),
  addonPurchased: (count: number) => appError('ERR_API_001', { message: `Cannot delete: ${count} sponsor(s) have purchased this add-on.` }),
  tierCapacity: (name: string, max: number) => appError('ERR_API_001', { message: `${name} is sold out (${max} max).` }),
  sponsorPresent: (company: string) => appError('ERR_API_001', { message: `${company} is already a sponsor of this event.` }),
  offerAllowance: (max: number) => appError('ERR_API_001', { message: `Up to ${max} offers per booth. Remove one first.` }),
  partnerLinkInvalid: () => appError('ERR_API_001', { message: PARTNER_LINK_INVALID_MESSAGE }),
} as const;

export function rethrowPartnerCompAllocationError(error: unknown): never {
  if (error instanceof PartnerPassBudgetError) {
    throw sponsorshipPublicError.partnerLinkInvalid();
  }
  throw error;
}

/** Only used at sponsorship unique writes, never preflight or post-commit reads/effects. */
export function sponsorshipUniqueConflict(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw appError('ERR_API_006');
  throw error;
}

/** Non-retrying transactions still expose the canonical conflict, never driver text. */
export function sponsorshipTransactionConflict(error: unknown): never {
  if (isPrismaSerializationConflict(error)) throw appError('ERR_API_006');
  throw error;
}
