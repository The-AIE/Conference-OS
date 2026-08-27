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
import {
  applyQueueDefaultPriority,
  type SupportCasePriorityName,
} from '@/lib/support/workflow-config';

/**
 * Ensure the five default support queues exist for an event.
 * Idempotent; does not overwrite existing inboundAddress / slaMinutes.
 *
 * #1601 defaultPriority is reconciled specially (unlike inboundAddress /
 * slaMinutes): a NULL defaultPriority on an already-existing default queue
 * is backfilled from DEFAULT_SUPPORT_QUEUES on every call. This closes a
 * rollout/rollback race the migration's one-time backfill can't cover on
 * its own — an older app instance still writing during a zero-downtime
 * deploy (or a restored rollback) creates the row with the pre-#1601
 * `create` call, which omits defaultPriority entirely, leaving it NULL
 * even after the migration has already run its backfill. Safe to do
 * unconditionally because no organizer-facing action can set or clear
 * SupportQueue.defaultPriority (see actions/queues.ts — that's Phase 3/
 * #1602 UI, not yet built), so NULL here can only mean "not yet seeded,"
 * never a deliberate opt-out.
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
        // updateMany + a `defaultPriority: null` guard (rather than
        // `update({ where: { id } })`) so a hypothetical future writer that
        // sets a deliberate non-null value between the read above and this
        // write can never be clobbered — the guard makes the write a no-op
        // instead of a blind overwrite (Codex review note on PR #1601).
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
        // #1601: seed the queue-level initial-priority default (e.g. Sponsors
        // → HIGH). Existing rows are never overwritten here — the migration's
        // one-time backfill covers queues that already existed pre-#1601.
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
 * #1601 Resolve the INITIAL priority for a brand-new SupportCase being
 * created in `queueId`, per that queue's `defaultPriority` (e.g. Sponsors →
 * HIGH). Called once, at case-creation time only — never on an appended
 * (existing-case) inbound, and never again afterward, so it can never
 * silently reset an organizer's manual override.
 *
 * Falls back to NORMAL — without throwing — only when the lookup succeeds
 * but finds no row (queue id not found), matching the column's own "null
 * falls back to NORMAL" semantics. A genuine query failure (DB error) still
 * throws and is not swallowed here; a concurrently deleted queue would
 * separately fail the case's queueId foreign key on create.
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
