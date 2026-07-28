/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import { prisma } from '@/lib/db';
import {
  DEFAULT_SUPPORT_QUEUES,
  DEFAULT_SUPPORT_QUEUE_SLUG,
} from '@/lib/support/defaults';
import { normalizeEmail } from '@/lib/support/parse';

/**
 * Ensure the five default support queues exist for an event.
 * Idempotent; does not overwrite existing inboundAddress / slaMinutes.
 */
export async function ensureDefaultSupportQueues(
  eventId: string,
  options?: {
    /** Base domain for generated addresses, e.g. support.example.com */
    inboundDomain?: string | null;
    /** Event slug used in local-part: `{slug}-{queue}@domain` */
    eventSlug?: string | null;
  }
): Promise<{ created: number; queues: { id: string; slug: string }[] }> {
  const domain =
    options?.inboundDomain?.trim().toLowerCase() ||
    process.env.SUPPORT_INBOUND_DOMAIN?.trim().toLowerCase() ||
    null;
  const eventSlug = options?.eventSlug?.trim().toLowerCase() || null;

  let created = 0;
  const queues: { id: string; slug: string }[] = [];

  for (const def of DEFAULT_SUPPORT_QUEUES) {
    const existing = await prisma.supportQueue.findUnique({
      where: { eventId_slug: { eventId, slug: def.slug } },
      select: { id: true, slug: true },
    });
    if (existing) {
      queues.push(existing);
      continue;
    }

    let inboundAddress: string | null = null;
    if (domain && eventSlug) {
      inboundAddress = normalizeEmail(`${eventSlug}-${def.slug}@${domain}`);
    }

    const row = await prisma.supportQueue.create({
      data: {
        eventId,
        name: def.name,
        slug: def.slug,
        isDefault: def.isDefault,
        sortOrder: def.sortOrder,
        slaMinutes: def.slaMinutes,
        inboundAddress,
      },
      select: { id: true, slug: true },
    });
    created += 1;
    queues.push(row);
  }

  return { created, queues };
}

/** Default (General) queue id for an event, or null if none. */
export async function getDefaultSupportQueueId(
  eventId: string
): Promise<string | null> {
  const byFlag = await prisma.supportQueue.findFirst({
    where: { eventId, isDefault: true },
    select: { id: true },
    orderBy: { sortOrder: 'asc' },
  });
  if (byFlag) return byFlag.id;

  const bySlug = await prisma.supportQueue.findUnique({
    where: {
      eventId_slug: { eventId, slug: DEFAULT_SUPPORT_QUEUE_SLUG },
    },
    select: { id: true },
  });
  return bySlug?.id ?? null;
}
