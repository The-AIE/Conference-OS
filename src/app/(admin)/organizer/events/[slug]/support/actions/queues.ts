'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { SupportCasePriority } from '@prisma/client';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { normalizeEmail } from '@/lib/support/parse';
import { slugifySupportQueueName } from '@/lib/support/queue-slug';
import {
  log,
  isSupportCasePriority,
  refreshSupport,
  resolveEvent,
  type SupportActionResult,
} from './_shared';

// ── Queue CRUD / defaults / CSAT / auto-ack ────────────────────────────

export async function createSupportQueueAction(
  slug: string,
  input: {
    name: string;
    inboundAddress?: string | null;
    slaMinutes?: number | null;
    isDefault?: boolean;
    defaultPriority?: string;
  }
): Promise<SupportActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const name = (input.name ?? '').trim();
    if (name.length < 1 || name.length > 80) {
      return { success: false, error: 'Name must be 1–80 characters' };
    }
    const defaultPriority =
      input.defaultPriority === undefined ? 'NORMAL' : input.defaultPriority;
    if (!isSupportCasePriority(defaultPriority)) {
      return { success: false, error: 'Invalid default priority' };
    }

    const baseSlug = slugifySupportQueueName(name);
    let candidate = baseSlug;
    let n = 2;
    while (
      await prisma.supportQueue.findUnique({
        where: { eventId_slug: { eventId: event.id, slug: candidate } },
        select: { id: true },
      })
    ) {
      candidate = `${baseSlug}-${n}`.slice(0, 48);
      n += 1;
      if (n > 50) {
        return { success: false, error: 'Could not allocate a unique slug' };
      }
    }

    const maxSort = await prisma.supportQueue.aggregate({
      where: { eventId: event.id },
      _max: { sortOrder: true },
    });
    const sortOrder = (maxSort._max.sortOrder ?? 0) + 10;

    const inbound = input.inboundAddress
      ? normalizeEmail(input.inboundAddress)
      : null;
    const sla =
      input.slaMinutes == null || Number.isNaN(Number(input.slaMinutes))
        ? null
        : Math.max(0, Math.min(100_000, Math.floor(Number(input.slaMinutes))));

    if (input.isDefault) {
      await prisma.supportQueue.updateMany({
        where: { eventId: event.id, isDefault: true },
        data: { isDefault: false },
      });
    }

    const row = await prisma.supportQueue.create({
      data: {
        eventId: event.id,
        name,
        slug: candidate,
        inboundAddress: inbound,
        slaMinutes: sla,
        isDefault: Boolean(input.isDefault),
        sortOrder,
        // Organizer-created queues always persist an explicit value, including
        // NORMAL. Null remains a legacy read fallback only.
        defaultPriority,
      },
      select: { id: true },
    });

    refreshSupport(slug);
    return { success: true, id: row.id };
  } catch (error) {
    log.error('createSupportQueueAction failed:', error);
    return { success: false, error: 'Failed to create queue' };
  }
}

export async function updateSupportQueueAction(
  slug: string,
  queueId: string,
  input: {
    name?: string;
    inboundAddress?: string | null;
    slaMinutes?: number | null;
    isDefault?: boolean;
    sortOrder?: number;
    defaultPriority?: string;
  }
): Promise<SupportActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (
      input.defaultPriority !== undefined &&
      !isSupportCasePriority(input.defaultPriority)
    ) {
      return { success: false, error: 'Invalid default priority' };
    }

    const existing = await prisma.supportQueue.findFirst({
      where: { id: queueId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Queue not found' };

    const data: {
      name?: string;
      inboundAddress?: string | null;
      slaMinutes?: number | null;
      isDefault?: boolean;
      sortOrder?: number;
      defaultPriority?: SupportCasePriority;
    } = {};

    if (input.name != null) {
      const name = input.name.trim();
      if (name.length < 1 || name.length > 80) {
        return { success: false, error: 'Name must be 1–80 characters' };
      }
      data.name = name;
    }
    if (input.inboundAddress !== undefined) {
      data.inboundAddress = input.inboundAddress
        ? normalizeEmail(input.inboundAddress)
        : null;
    }
    if (input.slaMinutes !== undefined) {
      data.slaMinutes =
        input.slaMinutes == null || Number.isNaN(Number(input.slaMinutes))
          ? null
          : Math.max(
              0,
              Math.min(100_000, Math.floor(Number(input.slaMinutes)))
            );
    }
    if (input.sortOrder != null && Number.isFinite(input.sortOrder)) {
      data.sortOrder = Math.floor(input.sortOrder);
    }
    if (input.defaultPriority !== undefined) {
      // This changes only the default read by future case creation. Existing
      // SupportCase rows are deliberately never rewritten here.
      data.defaultPriority = input.defaultPriority;
    }
    if (input.isDefault === true) {
      await prisma.supportQueue.updateMany({
        where: { eventId: event.id, isDefault: true },
        data: { isDefault: false },
      });
      data.isDefault = true;
    } else if (input.isDefault === false) {
      data.isDefault = false;
    }

    await prisma.supportQueue.update({
      where: { id: existing.id },
      data,
    });

    refreshSupport(slug);
    return { success: true, id: existing.id };
  } catch (error) {
    log.error('updateSupportQueueAction failed:', error);
    return { success: false, error: 'Failed to update queue' };
  }
}

export async function deleteSupportQueueAction(
  slug: string,
  queueId: string
): Promise<SupportActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const existing = await prisma.supportQueue.findFirst({
      where: { id: queueId, eventId: event.id },
      select: {
        id: true,
        isDefault: true,
        _count: { select: { cases: true } },
      },
    });
    if (!existing) return { success: false, error: 'Queue not found' };
    if (existing.isDefault) {
      return {
        success: false,
        error: 'Cannot delete the default queue. Mark another queue as default first.',
        code: 'default_queue',
      };
    }
    if (existing._count.cases > 0) {
      return {
        success: false,
        error: `Queue still has ${existing._count.cases} case(s). Move them first.`,
        code: 'has_cases',
      };
    }

    await prisma.queueRoutingRule.deleteMany({ where: { queueId: existing.id } });
    await prisma.supportQueue.delete({ where: { id: existing.id } });

    refreshSupport(slug);
    return { success: true, id: existing.id };
  } catch (error) {
    log.error('deleteSupportQueueAction failed:', error);
    return { success: false, error: 'Failed to delete queue' };
  }
}

export async function ensureDefaultQueuesAction(
  slug: string
): Promise<SupportActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const { ensureDefaultSupportQueues } = await import(
      '@/lib/support/queues'
    );
    const result = await ensureDefaultSupportQueues(event.id, {
      eventSlug: event.slug,
    });
    refreshSupport(slug);
    return {
      success: true,
      message:
        result.created > 0
          ? `Created ${result.created} default queue(s).`
          : 'Default queues already present.',
    };
  } catch (error) {
    log.error('ensureDefaultQueuesAction failed:', error);
    return { success: false, error: 'Failed to seed default queues' };
  }
}

export async function setQueueCsatEnabledAction(
  slug: string,
  queueSlug: string,
  csatEnabled: boolean
): Promise<SupportActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const qSlug = queueSlug.trim().toLowerCase();
    if (!qSlug) return { success: false, error: 'Invalid queue' };

    const queue = await prisma.supportQueue.findFirst({
      where: { eventId: event.id, slug: qSlug },
      select: { id: true },
    });
    if (!queue) return { success: false, error: 'Queue not found' };

    const {
      SUPPORT_WORKFLOWS_INTEGRATION_ID,
      parseSupportWorkflowsConfig,
    } = await import('@/lib/support/workflow-config');

    const existing = await prisma.eventIntegration.findUnique({
      where: {
        eventId_integrationId: {
          eventId: event.id,
          integrationId: SUPPORT_WORKFLOWS_INTEGRATION_ID,
        },
      },
      select: { id: true, config: true },
    });

    const parsed = parseSupportWorkflowsConfig(existing?.config ?? null);
    const queues = { ...(parsed.queues ?? {}) };
    queues[qSlug] = { ...(queues[qSlug] ?? {}), csatEnabled };
    const nextConfig = { ...parsed, queues };

    if (existing) {
      await prisma.eventIntegration.update({
        where: { id: existing.id },
        data: { config: nextConfig },
      });
    } else {
      await prisma.eventIntegration.create({
        data: {
          eventId: event.id,
          integrationId: SUPPORT_WORKFLOWS_INTEGRATION_ID,
          enabled: true,
          config: nextConfig,
        },
      });
    }

    refreshSupport(slug);
    return { success: true, message: `CSAT ${csatEnabled ? 'enabled' : 'disabled'} for queue` };
  } catch (error) {
    log.error('setQueueCsatEnabledAction failed:', error);
    return { success: false, error: 'Failed to update CSAT setting' };
  }
}

// Patch queue workflow settings for tags, snoozing, saved views, and automatic acknowledgments.

async function patchQueueWorkflowConfig(
  eventId: string,
  queueSlug: string,
  patch: Record<string, unknown>,
) {
  const {
    SUPPORT_WORKFLOWS_INTEGRATION_ID,
    parseSupportWorkflowsConfig,
  } = await import('@/lib/support/workflow-config');
  const existing = await prisma.eventIntegration.findUnique({
    where: {
      eventId_integrationId: {
        eventId,
        integrationId: SUPPORT_WORKFLOWS_INTEGRATION_ID,
      },
    },
    select: { id: true, config: true },
  });
  const parsed = parseSupportWorkflowsConfig(existing?.config ?? null);
  const queues = { ...(parsed.queues ?? {}) };
  queues[queueSlug] = { ...(queues[queueSlug] ?? {}), ...patch };
  const nextConfig = { ...parsed, queues };
  if (existing) {
    await prisma.eventIntegration.update({
      where: { id: existing.id },
      data: { config: nextConfig },
    });
  } else {
    await prisma.eventIntegration.create({
      data: {
        eventId,
        integrationId: SUPPORT_WORKFLOWS_INTEGRATION_ID,
        enabled: true,
        config: nextConfig,
      },
    });
  }
}

export async function setQueueAutoAckAction(
  slug: string,
  queueSlug: string,
  input: { autoAckEnabled: boolean; autoAckTemplate: string }
): Promise<SupportActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    const qSlug = queueSlug.trim().toLowerCase();
    const queue = await prisma.supportQueue.findFirst({
      where: { eventId: event.id, slug: qSlug },
      select: { id: true },
    });
    if (!queue) return { success: false, error: 'Queue not found' };
    const template = (input.autoAckTemplate ?? '').slice(0, 8000);
    await patchQueueWorkflowConfig(event.id, qSlug, {
      autoAckEnabled: Boolean(input.autoAckEnabled),
      autoAckTemplate: template,
    });
    refreshSupport(slug);
    return { success: true, message: 'Auto-ack settings saved' };
  } catch (error) {
    log.error('setQueueAutoAckAction failed:', error);
    return { success: false, error: 'Failed to save auto-ack settings' };
  }
}
