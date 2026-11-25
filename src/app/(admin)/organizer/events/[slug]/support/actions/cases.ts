'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { sendSupportCaseReply } from '@/lib/support/outbound';
import {
  canTransitionSupportCaseStatus,
  isSupportCaseStatus,
  supportCaseStatusSideEffects,
  type SupportCaseStatusValue,
} from '@/lib/support/status';
import {
  log,
  isSupportCasePriority,
  refreshSupport,
  resolveEvent,
  type SupportActionResult,
} from './_shared';

// ── Case reply / status / assignee / notes / presence / tags / snooze ──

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
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: slug });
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
    await requireEventPermission('event:manage', { eventSlug: slug });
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
    await requireEventPermission('event:manage', { eventSlug: slug });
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
    await requireEventPermission('event:manage', { eventSlug: slug });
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
    const actorClerkId = await requireEventPermission('event:manage', { eventSlug: slug });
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
    const actorClerkId = await requireEventPermission('event:manage', { eventSlug: slug });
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
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: slug });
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
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (!isSupportCasePriority(priority)) {
      return { success: false, error: 'Invalid priority' };
    }

    const existing = await prisma.supportCase.findFirst({
      where: { id: caseId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Case not found' };

    await prisma.supportCase.update({
      where: { id: existing.id },
      data: { priority },
    });

    refreshSupport(slug, caseId);
    return { success: true, id: existing.id };
  } catch (error) {
    log.error('updateSupportCasePriorityAction failed:', error);
    return { success: false, error: 'Failed to update priority' };
  }
}

export async function transferSupportCaseEventAction(
  slug: string,
  caseId: string,
  destinationEventId: string,
  reason?: string | null,
): Promise<SupportActionResult> {
  try {
    const actorId = await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const existing = await prisma.supportCase.findFirst({
      where: { id: caseId, eventId: event.id },
      select: { id: true, eventId: true, queueId: true, number: true },
    });
    if (!existing) return { success: false, error: 'Case not found' };

    const dest = await prisma.event.findUnique({
      where: { id: destinationEventId },
      select: { id: true, slug: true },
    });
    if (!dest) return { success: false, error: 'Destination event not found' };

    const { transferSupportCaseToEvent } = await import(
      '@/lib/support/transfer-event'
    );
    const result = await transferSupportCaseToEvent({
      caseId: existing.id,
      destinationEventId: dest.id,
      actorId,
      reason,
      expectedEventId: existing.eventId,
      expectedQueueId: existing.queueId,
      expectedNumber: existing.number,
    });
    if (!result.ok) return { success: false, error: result.error };

    refreshSupport(result.sourceEventSlug, result.caseId);
    refreshSupport(result.destinationEventSlug, result.caseId);
    return {
      success: true,
      id: result.caseId,
      message: `Moved to ${result.destinationEventSlug} as CASE-${result.destinationNumber}`,
    };
  } catch (error) {
    log.error('transferSupportCaseEventAction failed:', error);
    return { success: false, error: 'Failed to transfer case' };
  }
}

export async function moveSupportCaseQueueAction(
  slug: string,
  caseId: string,
  queueId: string
): Promise<SupportActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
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

export async function setSupportCaseTagsAction(
  slug: string,
  caseId: string,
  tags: string[]
): Promise<SupportActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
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
    await requireEventPermission('event:manage', { eventSlug: slug });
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
