/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';

const log = createLogger('consent-event-name');

/**
 * The event name consent evidence quotes. The registration or seat claim has
 * already committed when this runs, so a failed lookup falls back to generic
 * wording rather than skipping consent capture (#329, CodeRabbit review
 * 6051129517). Shared by the registration and group-claim actions (#329
 * r4691121297).
 */
export async function eventNameForConsent(eventId: string): Promise<string> {
  try {
    const event = await prisma.event.findUnique({ where: { id: eventId }, select: { name: true } });
    return event?.name ?? 'this event';
  } catch (error) {
    log.warn('Event name lookup for consent capture failed; using generic wording', {
      errorName: error instanceof Error ? error.name : 'unknown',
    });
    return 'this event';
  }
}
