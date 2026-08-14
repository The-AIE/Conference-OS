'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createLogger } from "@/lib/logger";
import type { Prisma, QueueRoutingMatchKind, SupportCasePriority } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { sendSupportCaseReply } from '@/lib/support/outbound';
import { normalizeEmail } from '@/lib/support/parse';
import { slugifySupportQueueName } from '@/lib/support/queue-slug';
import {
  canTransitionSupportCaseStatus,
  isSupportCaseStatus,
  supportCaseStatusSideEffects,
  type SupportCaseStatusValue,
} from '@/lib/support/status';

const log = createLogger("slug-support-actions");

export type SupportActionResult =
  | { success: true; id?: string; message?: string }
  | { success: false; error: string; code?: string };

const ROUTING_MATCH_KINDS: readonly QueueRoutingMatchKind[] = [
  'TO_ADDRESS',
  'FROM_DOMAIN',
  'FROM_EMAIL',
  'SUBJECT_KEYWORD',
];

const PRIORITIES: readonly SupportCasePriority[] = [
  'LOW',
  'NORMAL',
  'HIGH',
  'URGENT',
];

function refreshSupport(slug: string, caseId?: string) {
  revalidatePath(`/organizer/events/${slug}/support`);
  revalidatePath(`/organizer/events/${slug}/support/settings`);
  if (caseId) {
    revalidatePath(`/organizer/events/${slug}/support/cases/${caseId}`);
  }
}

async function resolveEvent(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
}

// ── Case reply / status / assignee ─────────────────────────────────────

export async function replyToSupportCaseAction(
  slug: string,
  caseId: string,
  body: string,
  options?: {
    expectedLastMessageId?: string | null;
    replyAll?: boolean;
  }
): Promise<SupportActionResult> {
  try {
    const clerkUserId = await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const result = await sendSupportCaseReply({
      caseId,
      eventId: event.id,
      body,
      actorClerkId: clerkUserId,
      expectedLastMessageId: options?.expectedLastMessageId,
      replyAll: options?.replyAll,
    });

    if (!result.ok) {
      return { success: false, error: result.error, code: result.code };
    }

    refreshSupport(slug, caseId);
    return {
      success: true,
      id: result.supportMessageId,
      message: result.firstResponseStamped
        ? 'Reply sent. First response time recorded.'
        : 'Reply sent.',
    };
  } catch (error) {
    log.error('replyToSupportCaseAction failed:', error);
    return { success: false, error: 'Failed to send reply' };
  }
}

export async function addSupportCaseParticipantAction(
  slug: string,
  caseId: string,
  email: string,
  name?: string | null
): Promise<SupportActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    const { normalizeEmail } = await import('@/lib/support/parse');
    const { isAutomatedSenderAddress } = await import('@/lib/support/rules');
    const em = normalizeEmail(email);
    if (!em) return { success: false, error: 'Invalid email' };
    if (isAutomatedSenderAddress(em)) {
      return { success: false, error: 'Automation addresses cannot be participants' };
    }
    // #924: reject the event support mailbox and ALL queue inbound addresses
    // for this event (not just one queue) — they would mail-loop on reply-all.
    const [eventRow, queueRows] = await Promise.all([
      prisma.event.findUnique({
        where: { id: event.id },
        select: { supportEmail: true },
      }),
      prisma.supportQueue.findMany({
        where: { eventId: event.id },
        select: { inboundAddress: true },
      }),
    ]);
    const blocked = new Set<string>();
    const supportEm = normalizeEmail(eventRow?.supportEmail);
    if (supportEm) blocked.add(supportEm);
    for (const q of queueRows) {
      const inbound = normalizeEmail(q.inboundAddress);
      if (inbound) blocked.add(inbound);
    }
    if (blocked.has(em)) {
      return {
        success: false,
        error: 'Event support and queue inbound addresses cannot be participants',
      };
    }
    const supportCase = await prisma.supportCase.findFirst({
      where: { id: caseId, eventId: event.id },
      select: { id: true },
    });
    if (!supportCase) return { success: false, error: 'Case not found' };

    await prisma.supportCaseParticipant.upsert({
      where: { caseId_email: { caseId: supportCase.id, email: em } },
      create: {
        caseId: supportCase.id,
        email: em,
        name: name?.trim() || null,
        source: 'MANUAL',
      },
      update: { name: name?.trim() || null, source: 'MANUAL' },
    });
    refreshSupport(slug, caseId);
    return { success: true };
  } catch (error) {
    log.error('addSupportCaseParticipantAction failed:', error);
    return { success: false, error: 'Failed to add participant' };
  }
}

export async function removeSupportCaseParticipantAction(
  slug: string,
  caseId: string,
  participantId: string
): Promise<SupportActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    const supportCase = await prisma.supportCase.findFirst({
      where: { id: caseId, eventId: event.id },
      select: { id: true },
    });
    if (!supportCase) return { success: false, error: 'Case not found' };
    await prisma.supportCaseParticipant.deleteMany({
      where: { id: participantId, caseId: supportCase.id },
    });
    refreshSupport(slug, caseId);
    return { success: true };
  } catch (error) {
    log.error('removeSupportCaseParticipantAction failed:', error);
    return { success: false, error: 'Failed to remove participant' };
  }
}

export async function updateSupportCaseStatusAction(
  slug: string,
  caseId: string,
  status: string
): Promise<SupportActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (!isSupportCaseStatus(status)) {
      return { success: false, error: 'Invalid status', code: 'bad_status' };
    }

    const existing = await prisma.supportCase.findFirst({
      where: { id: caseId, eventId: event.id },
      select: { id: true, status: true },
    });
    if (!existing) return { success: false, error: 'Case not found' };

    if (!canTransitionSupportCaseStatus(existing.status, status)) {
      return {
        success: false,
        error: `Cannot change status from ${existing.status} to ${status}`,
        code: 'bad_transition',
      };
    }
    if (existing.status === status) {
      return { success: true, id: existing.id };
    }

    const side = supportCaseStatusSideEffects(status as SupportCaseStatusValue);
    await prisma.supportCase.update({
      where: { id: existing.id },
      data: {
        status,
        resolvedAt: side.resolvedAt,
      },
    });

    // #893 CSAT one-shot on resolve (default-off per queue)
    if (status === 'RESOLVED' && existing.status !== 'RESOLVED') {
      const { maybeSendCsatOnResolve } = await import('@/lib/support/csat');
      void maybeSendCsatOnResolve({
        caseId: existing.id,
        eventId: event.id,
      }).catch(() => undefined);
    }

    refreshSupport(slug, caseId);
    return { success: true, id: existing.id };
  } catch (error) {
    log.error('updateSupportCaseStatusAction failed:', error);
    return { success: false, error: 'Failed to update status' };
  }
}

export async function updateSupportCaseAssigneeAction(
  slug: string,
  caseId: string,
  assigneeClerkId: string | null
): Promise<SupportActionResult> {
  try {
    const actorClerkId = await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const existing = await prisma.supportCase.findFirst({
      where: { id: caseId, eventId: event.id },
      select: {
        id: true,
        number: true,
        subject: true,
        queueId: true,
        assigneeClerkId: true,
      },
    });
    if (!existing) return { success: false, error: 'Case not found' };

    const next =
      assigneeClerkId && assigneeClerkId.trim()
        ? assigneeClerkId.trim()
        : null;

    if (next) {
      const member = await prisma.eventMember.findFirst({
        where: {
          eventId: event.id,
          status: 'ACTIVE',
          userId: next,
        },
        select: { id: true },
      });
      if (!member) {
        return {
          success: false,
          error: 'Assignee must be an active event member with a linked Clerk user.',
          code: 'bad_assignee',
        };
      }
    }

    await prisma.supportCase.update({
      where: { id: existing.id },
      data: { assigneeClerkId: next },
    });

    // #890: email assignee when newly assigned (never the actor)
    if (next && next !== existing.assigneeClerkId) {
      const { notifyCaseCollaborator } = await import(
        '@/lib/support/case-notifications'
      );
      void notifyCaseCollaborator({
        eventId: event.id,
        eventSlug: event.slug,
        eventName: event.name,
        caseId: existing.id,
        caseNumber: existing.number,
        caseSubject: existing.subject,
        queueId: existing.queueId,
        actorClerkId,
        recipientClerkId: next,
        kind: 'assigned',
      }).catch(() => undefined);
    }

    refreshSupport(slug, caseId);
    return { success: true, id: existing.id };
  } catch (error) {
    log.error('updateSupportCaseAssigneeAction failed:', error);
    return { success: false, error: 'Failed to update assignee' };
  }
}

export async function addSupportCaseNoteAction(
  slug: string,
  caseId: string,
  bodyMarkdown: string
): Promise<SupportActionResult> {
  try {
    const actorClerkId = await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const body = (bodyMarkdown ?? '').trim();
    if (body.length < 1 || body.length > 8000) {
      return {
        success: false,
        error: 'Note must be 1–8000 characters',
        code: 'bad_body',
      };
    }

    const supportCase = await prisma.supportCase.findFirst({
      where: { id: caseId, eventId: event.id },
      select: {
        id: true,
        number: true,
        subject: true,
        queueId: true,
      },
    });
    if (!supportCase) return { success: false, error: 'Case not found' };

    const members = await prisma.eventMember.findMany({
      where: { eventId: event.id, status: 'ACTIVE', userId: { not: null } },
      select: { userId: true, email: true },
    });

    const { resolveMentionedClerkIds, notifyCaseCollaborator } = await import(
      '@/lib/support/case-notifications'
    );
    const mentionedClerkIds = resolveMentionedClerkIds(
      body,
      members.map((m) => ({ userId: m.userId, email: m.email })),
    );

    const note = await prisma.supportCaseNote.create({
      data: {
        caseId: supportCase.id,
        authorClerkId: actorClerkId,
        bodyMarkdown: body,
        mentionedClerkIds,
      },
      select: { id: true },
    });

    // Fan out mention emails (internal organizers only)
    // #924: scope the idempotency key to this specific note (not just
    // case+recipient) so a second @mention of the same person in a later
    // note on the same case isn't silently deduped by Resend as a repeat
    // of the first mention's email.
    for (const recipientClerkId of mentionedClerkIds) {
      void notifyCaseCollaborator({
        eventId: event.id,
        eventSlug: event.slug,
        eventName: event.name,
        caseId: supportCase.id,
        caseNumber: supportCase.number,
        caseSubject: supportCase.subject,
        queueId: supportCase.queueId,
        actorClerkId,
        recipientClerkId,
        kind: 'mention',
        excerpt: body,
        idempotencyKey: `support-collab-mention-${note.id}-${recipientClerkId}`,
      }).catch(() => undefined);
    }

    refreshSupport(slug, caseId);
    return { success: true, id: note.id };
  } catch (error) {
    log.error('addSupportCaseNoteAction failed:', error);
    return { success: false, error: 'Failed to add note' };
  }
}

/** #894 presence heartbeat — one upsert per viewer. */
export async function heartbeatSupportCasePresenceAction(
  slug: string,
  caseId: string,
  isReplying: boolean
): Promise<
  | { success: true; viewers: Array<{ clerkId: string; isReplying: boolean; lastSeenAt: string; label: string }> }
  | { success: false; error: string }
> {
  try {
    const clerkUserId = await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const supportCase = await prisma.supportCase.findFirst({
      where: { id: caseId, eventId: event.id },
      select: { id: true },
    });
    if (!supportCase) return { success: false, error: 'Case not found' };

    const now = new Date();
    await prisma.supportCaseViewer.upsert({
      where: {
        caseId_clerkId: { caseId: supportCase.id, clerkId: clerkUserId },
      },
      create: {
        caseId: supportCase.id,
        clerkId: clerkUserId,
        lastSeenAt: now,
        isReplying,
      },
      update: {
        lastSeenAt: now,
        isReplying,
      },
    });

    const { PRESENCE_STALE_MS, isPresenceFresh } = await import(
      '@/lib/support/presence'
    );
    const cutoff = new Date(Date.now() - PRESENCE_STALE_MS);
    const rows = await prisma.supportCaseViewer.findMany({
      where: {
        caseId: supportCase.id,
        lastSeenAt: { gte: cutoff },
      },
      select: { clerkId: true, isReplying: true, lastSeenAt: true },
    });

    const members = await prisma.eventMember.findMany({
      where: {
        eventId: event.id,
        userId: { in: rows.map((r) => r.clerkId) },
      },
      select: { userId: true, email: true },
    });
    const labelById = new Map(
      members
        .filter((m): m is typeof m & { userId: string } => Boolean(m.userId))
        .map((m) => [m.userId, m.email]),
    );

    const viewers = rows
      .filter((r) => isPresenceFresh(r.lastSeenAt))
      .map((r) => ({
        clerkId: r.clerkId,
        isReplying: r.isReplying,
        lastSeenAt: r.lastSeenAt.toISOString(),
        label: labelById.get(r.clerkId) ?? r.clerkId.slice(-8),
      }));

    return { success: true, viewers };
  } catch (error) {
    log.error('heartbeatSupportCasePresenceAction failed:', error);
    return { success: false, error: 'Presence heartbeat failed' };
  }
}

export async function updateSupportCasePriorityAction(
  slug: string,
  caseId: string,
  priority: string
): Promise<SupportActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (!(PRIORITIES as readonly string[]).includes(priority)) {
      return { success: false, error: 'Invalid priority' };
    }

    const existing = await prisma.supportCase.findFirst({
      where: { id: caseId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Case not found' };

    await prisma.supportCase.update({
      where: { id: existing.id },
      data: { priority: priority as SupportCasePriority },
    });

    refreshSupport(slug, caseId);
    return { success: true, id: existing.id };
  } catch (error) {
    log.error('updateSupportCasePriorityAction failed:', error);
    return { success: false, error: 'Failed to update priority' };
  }
}

export async function moveSupportCaseQueueAction(
  slug: string,
  caseId: string,
  queueId: string
): Promise<SupportActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const [existing, queue] = await Promise.all([
      prisma.supportCase.findFirst({
        where: { id: caseId, eventId: event.id },
        select: { id: true },
      }),
      prisma.supportQueue.findFirst({
        where: { id: queueId, eventId: event.id },
        select: { id: true },
      }),
    ]);
    if (!existing) return { success: false, error: 'Case not found' };
    if (!queue) return { success: false, error: 'Queue not found' };

    await prisma.supportCase.update({
      where: { id: existing.id },
      data: { queueId: queue.id },
    });

    refreshSupport(slug, caseId);
    return { success: true, id: existing.id };
  } catch (error) {
    log.error('moveSupportCaseQueueAction failed:', error);
    return { success: false, error: 'Failed to move case' };
  }
}

// ── Queue CRUD ─────────────────────────────────────────────────────────

export async function createSupportQueueAction(
  slug: string,
  input: {
    name: string;
    inboundAddress?: string | null;
    slaMinutes?: number | null;
    isDefault?: boolean;
  }
): Promise<SupportActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const name = (input.name ?? '').trim();
    if (name.length < 1 || name.length > 80) {
      return { success: false, error: 'Name must be 1–80 characters' };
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
  }
): Promise<SupportActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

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
    await requireAdmin();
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
    await requireAdmin();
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
    await requireAdmin();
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
    await requireAdmin();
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

export async function ensureDefaultQueuesAction(
  slug: string
): Promise<SupportActionResult> {
  try {
    await requireAdmin();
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
    await requireAdmin();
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

// ── #891 tags / snooze / saved views / auto-ack settings ───────────────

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
    await requireAdmin();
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

export async function setSupportCaseTagsAction(
  slug: string,
  caseId: string,
  tags: string[]
): Promise<SupportActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    const existing = await prisma.supportCase.findFirst({
      where: { id: caseId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Case not found' };
    const cleaned = [
      ...new Set(
        tags
          .map((t) => t.trim().toLowerCase().slice(0, 40))
          .filter(Boolean),
      ),
    ].slice(0, 20);
    await prisma.supportCase.update({
      where: { id: existing.id },
      data: { tags: cleaned },
    });
    refreshSupport(slug, caseId);
    return { success: true };
  } catch (error) {
    log.error('setSupportCaseTagsAction failed:', error);
    return { success: false, error: 'Failed to update tags' };
  }
}

export async function snoozeSupportCaseAction(
  slug: string,
  caseId: string,
  snoozedUntil: string | null
): Promise<SupportActionResult> {
  try {
    await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    const existing = await prisma.supportCase.findFirst({
      where: { id: caseId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Case not found' };
    let until: Date | null = null;
    if (snoozedUntil) {
      until = new Date(snoozedUntil);
      if (Number.isNaN(until.getTime())) {
        return { success: false, error: 'Invalid snooze date' };
      }
    }
    await prisma.supportCase.update({
      where: { id: existing.id },
      data: { snoozedUntil: until },
    });
    refreshSupport(slug, caseId);
    return {
      success: true,
      message: until ? `Snoozed until ${until.toLocaleString()}` : 'Snooze cleared',
    };
  } catch (error) {
    log.error('snoozeSupportCaseAction failed:', error);
    return { success: false, error: 'Failed to snooze case' };
  }
}

/** Per-(event, owner) cap for SupportSavedView rows (#924). */
const SUPPORT_SAVED_VIEW_MAX_PER_OWNER = 25;
/** Reject filtersJson / sortJson larger than ~10KB serialized (#924). */
const SUPPORT_SAVED_VIEW_MAX_JSON_BYTES = 10 * 1024;

function supportSavedViewJsonByteLength(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value ?? null)).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Optional string fields only — rejects objects/arrays that would crash the desk. */
function isPlainStringRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function savedViewFiltersShapeOk(raw: unknown): boolean {
  if (!isPlainStringRecord(raw)) return false;
  for (const key of ['queue', 'status', 'assignee', 'tag', 'snoozed'] as const) {
    if (!(key in raw) || raw[key] == null) continue;
    if (typeof raw[key] !== 'string') return false;
  }
  return true;
}

function savedViewSortShapeOk(raw: unknown): boolean {
  if (!isPlainStringRecord(raw)) return false;
  if ('field' in raw && raw.field != null && typeof raw.field !== 'string') {
    return false;
  }
  if ('dir' in raw && raw.dir != null && typeof raw.dir !== 'string') {
    return false;
  }
  return true;
}

export async function saveSupportViewAction(
  slug: string,
  input: {
    name: string;
    filtersJson: Record<string, unknown>;
    sortJson: Record<string, unknown>;
    shared?: boolean;
  }
): Promise<SupportActionResult> {
  try {
    const clerkUserId = await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    const name = (input.name ?? '').trim().slice(0, 80);
    if (!name) return { success: false, error: 'Name required' };

    if (!savedViewFiltersShapeOk(input.filtersJson ?? {})) {
      return { success: false, error: 'Invalid filters shape' };
    }
    if (!savedViewSortShapeOk(input.sortJson ?? {})) {
      return { success: false, error: 'Invalid sort shape' };
    }

    const filtersBytes = supportSavedViewJsonByteLength(input.filtersJson);
    const sortBytes = supportSavedViewJsonByteLength(input.sortJson);
    if (
      filtersBytes > SUPPORT_SAVED_VIEW_MAX_JSON_BYTES ||
      sortBytes > SUPPORT_SAVED_VIEW_MAX_JSON_BYTES
    ) {
      return {
        success: false,
        error: 'Saved view filters/sort exceed the 10KB size limit',
      };
    }

    // Count + create must be atomic: two concurrent creates at count=24 must not
    // both pass and land at 26. Low-contention path — interactive transaction is enough (#924 / #940).
    const outcome = await prisma.$transaction(async (tx) => {
      const existingCount = await tx.supportSavedView.count({
        where: { eventId: event.id, ownerClerkId: clerkUserId },
      });
      if (existingCount >= SUPPORT_SAVED_VIEW_MAX_PER_OWNER) {
        return { limited: true as const };
      }
      const view = await tx.supportSavedView.create({
        data: {
          eventId: event.id,
          ownerClerkId: clerkUserId,
          name,
          filtersJson: input.filtersJson as Prisma.InputJsonValue,
          sortJson: input.sortJson as Prisma.InputJsonValue,
          shared: Boolean(input.shared),
        },
        select: { id: true },
      });
      return { limited: false as const, id: view.id };
    });
    if (outcome.limited) {
      return {
        success: false,
        error: `Limit of ${SUPPORT_SAVED_VIEW_MAX_PER_OWNER} saved views per event reached`,
      };
    }
    refreshSupport(slug);
    return {
      success: true,
      id: outcome.id,
      message: `Saved view “${name}”`,
    };
  } catch (error) {
    log.error('saveSupportViewAction failed:', error);
    return { success: false, error: 'Failed to save view' };
  }
}

export async function deleteSupportViewAction(
  slug: string,
  viewId: string
): Promise<SupportActionResult> {
  try {
    const clerkUserId = await requireAdmin();
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    // shared controls visibility only — delete is owner-only (#924).
    const result = await prisma.supportSavedView.deleteMany({
      where: {
        id: viewId,
        eventId: event.id,
        ownerClerkId: clerkUserId,
      },
    });
    if (result.count === 0) {
      return {
        success: false,
        error: 'View not found or you are not the owner',
      };
    }
    refreshSupport(slug);
    return { success: true };
  } catch (error) {
    log.error('deleteSupportViewAction failed:', error);
    return { success: false, error: 'Failed to delete view' };
  }
}
