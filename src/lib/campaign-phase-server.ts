/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import {
  resolveCampaignPhase,
  type CampaignHomepageAnchorReadiness,
  type ResolvedCampaignPhase,
} from '@/lib/campaign-phase';
import { prisma } from '@/lib/db';
import { isEventSellableTicketsSoldOut } from '@/lib/external-ticket';
import { createLogger } from '@/lib/logger';

const log = createLogger('lib-campaign-phase');

function databaseErrorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return 'unknown';
  }
  return String((error as { code: unknown }).code);
}

export interface LoadCampaignPhaseInput {
  eventId: string | null | undefined;
  now?: Date;
  /** Evaluates an anchor against each candidate's visibility overlay. */
  isHomepageAnchorReady?: CampaignHomepageAnchorReadiness;
}

/**
 * Read and resolve the active campaign phase for one featured event.
 * Every query failure degrades to null so a missing CampaignPhase table or a
 * transient database fault can never make the public page return 500.
 */
export async function loadCampaignPhase(
  input: LoadCampaignPhaseInput,
): Promise<ResolvedCampaignPhase | null> {
  const eventId = input.eventId?.trim();
  if (!eventId) return null;

  const now = input.now ?? new Date();

  try {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: {
        slug: true,
        status: true,
        endDate: true,
        ticketSaleOpen: true,
        externalTicketUrl: true,
        scheduleStatus: true,
        cfpOpen: true,
        ticketTypes: {
          where: { isComped: false, isScholarship: false },
          select: { quantity: true, sold: true },
        },
        campaignPhases: {
          where: { startsAt: { lte: now } },
          orderBy: [{ startsAt: 'desc' }, { key: 'asc' }],
          select: {
            key: true,
            label: true,
            startsAt: true,
            ctaText: true,
            ctaHref: true,
            altText: true,
            altHref: true,
            showKeys: true,
            hideKeys: true,
          },
        },
      },
    });

    if (!event) return null;

    return resolveCampaignPhase({
      phases: event.campaignPhases,
      now,
      event: {
        slug: event.slug,
        status: event.status,
        endDate: event.endDate,
        ticketSaleOpen: event.ticketSaleOpen,
        externalTicketUrl: event.externalTicketUrl,
        allSellableTicketsSoldOut: isEventSellableTicketsSoldOut(
          event.ticketTypes,
        ),
        scheduleStatus: event.scheduleStatus,
        cfpOpen: event.cfpOpen,
      },
      isHomepageAnchorReady: input.isHomepageAnchorReady,
    });
  } catch (error) {
    log.warn('campaign phase load failed; using no active phase', {
      code: databaseErrorCode(error),
    });
    return null;
  }
}
