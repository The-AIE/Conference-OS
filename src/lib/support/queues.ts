/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

import { prisma } from '@/lib/db';
import {
  DEFAULT_SUPPORT_QUEUES,
  DEFAULT_SUPPORT_QUEUE_SLUG,
} from '@/lib/support/defaults';
import { normalizeEmail } from '@/lib/support/parse';
import {
  applyQueueDefaultPriority,
  type SupportCasePriorityName,
} from '@/lib/support/workflow-config';

/**
 * Create the five default support queues idempotently without overwriting existing inbound
 * addresses or SLA values, and reconcile only null defaultPriority values on existing defaults.
 * Repeating that reconciliation closes the zero-downtime or rollback race where an older app
 * creates a post-migration row without the column; explicit organizer choices, including NORMAL,
 * are non-null and must never be overwritten.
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
      select: { id: true, slug: true, defaultPriority: true },
    });
    if (existing) {
      if (def.defaultPriority && existing.defaultPriority == null) {
        // Guard legacy priority reconciliation with updateMany and defaultPriority null so a concurrent
        // explicit choice cannot be overwritten.
        await prisma.supportQueue.updateMany({
          where: { id: existing.id, defaultPriority: null },
          data: { defaultPriority: def.defaultPriority },
        });
      }
      queues.push({ id: existing.id, slug: existing.slug });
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
        // Seed a new queue's initial priority from its definition. Only existing-row reconciliation
        // above is conditional on a stored null value.
        defaultPriority: def.defaultPriority ?? null,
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

/**
 * Resolve a new case's initial priority from its final queue exactly once at creation, never for
 * appended inbound mail or after an organizer override. Return NORMAL only when a successful lookup
 * finds no row or a null default, allow real database errors to throw, and let a concurrently
 * deleted queue fail later through its foreign key.
 */
export async function getNewCasePriorityForQueue(
  queueId: string
): Promise<SupportCasePriorityName> {
  const queue = await prisma.supportQueue.findUnique({
    where: { id: queueId },
    select: { defaultPriority: true },
  });
  return applyQueueDefaultPriority(queue?.defaultPriority ?? null);
}
