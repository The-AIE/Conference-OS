'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { QueueRoutingMatchKind } from '@prisma/client';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import {
  log,
  refreshSupport,
  resolveEvent,
  ROUTING_MATCH_KINDS,
  type SupportActionResult,
} from './_shared';

// ── Routing rules ──────────────────────────────────────────────────────

export async function createRoutingRuleAction(
  slug: string,
  input: {
    queueId: string;
    matchKind: string;
    matchValue: string;
    priority?: number;
    enabled?: boolean;
  }
): Promise<SupportActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    if (!(ROUTING_MATCH_KINDS as readonly string[]).includes(input.matchKind)) {
      return { success: false, error: 'Invalid match kind' };
    }
    const matchValue = (input.matchValue ?? '').trim().toLowerCase();
    if (!matchValue || matchValue.length > 320) {
      return {
        success: false,
        error: 'Match value is required (max 320 characters)',
      };
    }

    const queue = await prisma.supportQueue.findFirst({
      where: { id: input.queueId, eventId: event.id },
      select: { id: true },
    });
    if (!queue) return { success: false, error: 'Queue not found' };

    const priority =
      input.priority == null || Number.isNaN(Number(input.priority))
        ? 100
        : Math.max(0, Math.min(10_000, Math.floor(Number(input.priority))));

    const row = await prisma.queueRoutingRule.create({
      data: {
        eventId: event.id,
        queueId: queue.id,
        matchKind: input.matchKind as QueueRoutingMatchKind,
        matchValue,
        priority,
        enabled: input.enabled !== false,
      },
      select: { id: true },
    });

    refreshSupport(slug);
    return { success: true, id: row.id };
  } catch (error) {
    log.error('createRoutingRuleAction failed:', error);
    return { success: false, error: 'Failed to create routing rule' };
  }
}

export async function updateRoutingRuleAction(
  slug: string,
  ruleId: string,
  input: {
    queueId?: string;
    matchKind?: string;
    matchValue?: string;
    priority?: number;
    enabled?: boolean;
  }
): Promise<SupportActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const existing = await prisma.queueRoutingRule.findFirst({
      where: { id: ruleId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Rule not found' };

    const data: {
      queueId?: string;
      matchKind?: QueueRoutingMatchKind;
      matchValue?: string;
      priority?: number;
      enabled?: boolean;
    } = {};

    if (input.queueId) {
      const queue = await prisma.supportQueue.findFirst({
        where: { id: input.queueId, eventId: event.id },
        select: { id: true },
      });
      if (!queue) return { success: false, error: 'Queue not found' };
      data.queueId = queue.id;
    }
    if (input.matchKind != null) {
      if (!(ROUTING_MATCH_KINDS as readonly string[]).includes(input.matchKind)) {
        return { success: false, error: 'Invalid match kind' };
      }
      data.matchKind = input.matchKind as QueueRoutingMatchKind;
    }
    if (input.matchValue != null) {
      const matchValue = input.matchValue.trim().toLowerCase();
      if (!matchValue || matchValue.length > 320) {
        return {
          success: false,
          error: 'Match value is required (max 320 characters)',
        };
      }
      data.matchValue = matchValue;
    }
    if (input.priority != null && Number.isFinite(input.priority)) {
      data.priority = Math.max(0, Math.min(10_000, Math.floor(input.priority)));
    }
    if (input.enabled != null) {
      data.enabled = Boolean(input.enabled);
    }

    await prisma.queueRoutingRule.update({
      where: { id: existing.id },
      data,
    });

    refreshSupport(slug);
    return { success: true, id: existing.id };
  } catch (error) {
    log.error('updateRoutingRuleAction failed:', error);
    return { success: false, error: 'Failed to update routing rule' };
  }
}

export async function deleteRoutingRuleAction(
  slug: string,
  ruleId: string
): Promise<SupportActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const existing = await prisma.queueRoutingRule.findFirst({
      where: { id: ruleId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Rule not found' };

    await prisma.queueRoutingRule.delete({ where: { id: existing.id } });
    refreshSupport(slug);
    return { success: true, id: existing.id };
  } catch (error) {
    log.error('deleteRoutingRuleAction failed:', error);
    return { success: false, error: 'Failed to delete routing rule' };
  }
}
