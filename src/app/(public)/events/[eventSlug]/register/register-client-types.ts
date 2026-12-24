/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { EventStatus } from '@prisma/client';
import type { PublicRegistrationQuestion } from '@/lib/registration-questions';
import type { TierLadderStatus } from '@/lib/ticket-tiers';

export type AppliedDiscount = {
  id: string;
  discountPercent: number | null;
  discountAmount: number | null;
};

/**
 * Paid-checkout GET URL. Always includes registrationId and eventSlug so
 * first-time PENDING checkout-initiation still works without a token.
 * Sets `token` only when a non-empty confirmation capability is present.
 */
export function buildPaidCheckoutHref(
  registrationId: string,
  eventSlug: string,
  confirmationToken?: string | null
): string {
  const qs = new URLSearchParams();
  qs.set('registrationId', registrationId);
  qs.set('eventSlug', eventSlug);
  if (typeof confirmationToken === 'string' && confirmationToken.length > 0) {
    qs.set('token', confirmationToken);
  }
  return `/api/checkout?${qs.toString()}`;
}

export interface RegisterEventDTO {
  id: string;
  slug: string;
  name: string;
  startDate: Date;
  endDate: Date;
  timezone: string;
  status: EventStatus;
}

export interface RegisterTicketDTO {
  id: string;
  name: string;
  description: string | null;
  price: number;
  quantity: number;
  publishRemainingCount: boolean;
}

export interface RegisterClientProps {
  event: RegisterEventDTO;
  ticketTypes: Array<
    RegisterTicketDTO & {
      sold: number;
      held: number;
      remaining: number;
      ladderStatus?: TierLadderStatus;
      purchasable?: boolean;
    }
  >;
  registrationCount: number;
  totalCapacity: number;
  questions: PublicRegistrationQuestion[];
  /**
   * Submit the loaded TERMS updatedAt ISO value, or template for fallback terms, with clickwrap
   * acceptance. The server uses it to reject a stale tab.
   */
  termsDocumentUpdatedAt: string;
}
