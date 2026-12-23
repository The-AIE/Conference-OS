/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { unstable_cache } from 'next/cache';
import { prisma } from '@/lib/db';
import { getTicketInventoryCounts } from '@/app/(public)/events/[eventSlug]/register/inventory';
import { annotatePublicTicketsWithLadders } from '@/lib/public-tickets';
import {
  hasExternalTicketConfigured,
  isEventRegistrationClosed,
} from '@/lib/external-ticket';
import { createLogger } from '@/lib/logger';
import {
  PUBLIC_TICKET_REMAINING_CACHE_TAG,
  invalidatePublicTicketRemainingCounts,
} from '@/lib/public-ticket-remaining-cache';

export {
  PUBLIC_TICKET_REMAINING_CACHE_TAG,
  invalidatePublicTicketRemainingCounts,
};

export const PUBLIC_TICKET_REMAINING_CACHE_SECONDS = 60;

const log = createLogger('public-ticket-remaining');

export type PublicTicketRemainingScope = {
  organizationId: string;
  eventId: string;
};

export type PublicTicketRemainingCount = {
  ticketTypeId: string;
  remaining: number;
};

function nonNegativeInteger(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function isSchemaDriftError(error: unknown): error is { code: 'P2021' | 'P2022' } {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  const code = String(error.code);
  return code === 'P2021' || code === 'P2022';
}

/**
 * Uncached implementation exported for focused contract tests.
 *
 * The Organization relation is part of the query boundary: callers cannot
 * use a valid event id from another homepage/organization context. All ladder
 * siblings are loaded because an opted-out earlier tier can still determine
 * whether a later opted-in tier is actually purchasable.
 */
export async function loadPublicTicketRemainingCounts(
  scope: PublicTicketRemainingScope,
  now: Date = new Date(),
): Promise<PublicTicketRemainingCount[]> {
  if (!scope.organizationId.trim() || !scope.eventId.trim()) return [];

  try {
    const organization = await prisma.organization.findFirst({
      where: {
        id: scope.organizationId,
        featuredEventId: scope.eventId,
      },
      select: {
        id: true,
        featuredEvent: {
          where: publicEventListingWhere(),
          select: {
            id: true,
            status: true,
            visibility: true,
            demoMode: true,
            ticketSaleOpen: true,
            accessPasswordHash: true,
            externalTicketUrl: true,
            endDate: true,
            ticketTypes: {
              where: {
                quantity: { gt: 0 },
                isComped: false,
                isScholarship: false,
              },
              select: {
                id: true,
                quantity: true,
                publishRemainingCount: true,
                isComped: true,
                isScholarship: true,
                saleStartsAt: true,
                saleEndsAt: true,
                tierGroup: true,
                tierOrder: true,
                tierProgressionRule: true,
              },
            },
          },
        },
      },
    });

    const event = organization?.featuredEvent;
    if (
      !event ||
      event.id !== scope.eventId ||
      event.status !== 'PUBLISHED' ||
      (event.visibility !== null && event.visibility !== 'PUBLIC') ||
      event.demoMode === true ||
      !event.ticketSaleOpen ||
      event.accessPasswordHash !== null ||
      hasExternalTicketConfigured(event.externalTicketUrl) ||
      isEventRegistrationClosed({
        status: event.status,
        endDate: event.endDate,
        now,
      })
    ) {
      return [];
    }

    // Keep a redundant application-side filter. A stale client, hostile test
    // double, or future query refactor must not make private inventory public.
    const eligibleRows = event.ticketTypes.filter(
      (ticket) =>
        ticket.quantity > 0 &&
        ticket.isComped !== true &&
        ticket.isScholarship !== true,
    );
    if (eligibleRows.length === 0) return [];

    const inventory = await getTicketInventoryCounts(
      eligibleRows,
      { eventId: event.id },
      now,
    );
    const safeInventory = new Map(
      eligibleRows.map((ticket) => {
        const row = inventory.get(ticket.id);
        const sold = nonNegativeInteger(row?.sold ?? 0);
        const held = nonNegativeInteger(row?.held ?? 0);
        const occupied = sold + held;
        return [
          ticket.id,
          {
            occupied,
            remaining: Math.max(
              0,
              nonNegativeInteger(ticket.quantity) - occupied,
            ),
          },
        ] as const;
      }),
    );
    const annotated = annotatePublicTicketsWithLadders(
      eligibleRows,
      safeInventory,
      now,
    );

    return annotated
      .filter(
        (ticket) =>
          ticket.publishRemainingCount === true &&
          ticket.purchasable === true &&
          ticket.remaining > 0,
      )
      .map((ticket) => ({
        ticketTypeId: ticket.id,
        remaining: nonNegativeInteger(ticket.remaining),
      }));
  } catch (error) {
    if (!isSchemaDriftError(error)) throw error;
    log.warn(
      `[ticket-remaining] schema unavailable (${error.code}); hiding public counts.`,
    );
    return [];
  }
}

const getCachedPublicTicketRemainingCounts = unstable_cache(
  async (organizationId: string, eventId: string) =>
    loadPublicTicketRemainingCounts({ organizationId, eventId }),
  ['public-ticket-remaining-counts-v1'],
  {
    revalidate: PUBLIC_TICKET_REMAINING_CACHE_SECONDS,
    tags: [PUBLIC_TICKET_REMAINING_CACHE_TAG],
  },
);

/** Canonical cached public projection consumed by future homepage renderers. */
export async function getPublicTicketRemainingCounts(
  scope: PublicTicketRemainingScope,
): Promise<PublicTicketRemainingCount[]> {
  if (!scope.organizationId.trim() || !scope.eventId.trim()) return [];
  return getCachedPublicTicketRemainingCounts(
    scope.organizationId,
    scope.eventId,
  );
}
