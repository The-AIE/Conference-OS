/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

/**
 * Support workflow orchestration used by Inngest functions (#879).
 */

import type { SupportCasePriority } from '@prisma/client';
import { prisma } from '@/lib/db';
import { sendSupportAutoAck } from '@/lib/support/auto-ack';
import type { SupportCaseInboundEventData } from '@/lib/support/events';
import {
  claimSlaBreachDomainEvent,
  hasSlaBreachDomainEvent,
  notifyQueueOwnerEmail,
  notifySupportChannels,
} from '@/lib/support/notify';
import {
  evaluateIdleCase,
  evaluateKeywordTriggers,
  evaluateSlaBreach,
  IDLE_NUDGE_DOMAIN_EVENT,
  idleNudgeIdempotencyKey,
  mergeKeywordTriggerEffects,
} from '@/lib/support/rules';
import {
  parseSupportWorkflowsConfig,
  resolveQueueWorkflowConfig,
  SUPPORT_WORKFLOWS_INTEGRATION_ID,
  type SupportCasePriorityName,
} from '@/lib/support/workflow-config';

export async function loadWorkflowConfig(eventId: string) {
  const row = await prisma.eventIntegration.findUnique({
    where: {
      eventId_integrationId: {
        eventId,
        integrationId: SUPPORT_WORKFLOWS_INTEGRATION_ID,
      },
    },
    select: { config: true, enabled: true },
  });
  const parsed = parseSupportWorkflowsConfig(row?.config ?? null);
  if (row && row.enabled === false) {
    parsed.enabled = false;
  }
  return parsed;
}

/**
 * Handle one inbound: keyword triggers, new-case notify, auto-ack.
 */
export async function processSupportCaseInbound(
  data: SupportCaseInboundEventData
): Promise<Record<string, unknown>> {
  const supportCase = await prisma.supportCase.findUnique({
    where: { id: data.caseId },
    select: {
      id: true,
      number: true,
      status: true,
      priority: true,
      queueId: true,
      subject: true,
      fromEmail: true,
      eventId: true,
      assigneeClerkId: true,
      event: {
        select: { id: true, slug: true, name: true, supportEmail: true },
      },
      queue: {
        select: {
          id: true,
          name: true,
          slug: true,
          inboundAddress: true,
          slaMinutes: true,
        },
      },
    },
  });

  if (!supportCase) {
    return { ok: false, reason: 'case_not_found' };
  }

  const config = await loadWorkflowConfig(supportCase.eventId);
  const queueCfg = resolveQueueWorkflowConfig({
    config,
    queueSlug: supportCase.queue.slug,
    eventSupportEmail: supportCase.event.supportEmail,
  });

  if (!queueCfg.enabled) {
    return { ok: true, skipped: true, reason: 'workflows_disabled' };
  }

  const results: Record<string, unknown> = { ok: true };
  let priorityForNotify: string = supportCase.priority;

  // ── Keyword triggers (every inbound, DATA-driven) ────────────────────────
  const keywordText = [data.subject, data.bodyText ?? '']
    .filter(Boolean)
    .join('\n');
  const matches = evaluateKeywordTriggers(
    keywordText,
    queueCfg.keywordTriggers
  );
  if (matches.length > 0) {
    const effects = mergeKeywordTriggerEffects(
      supportCase.priority as SupportCasePriorityName,
      matches
    );
    const updates: {
      priority?: SupportCasePriority;
      queueId?: string;
    } = {};
    if (effects.priority !== supportCase.priority) {
      updates.priority = effects.priority as SupportCasePriority;
      priorityForNotify = effects.priority;
    }
    if (effects.targetQueueSlug) {
      const target = await prisma.supportQueue.findUnique({
        where: {
          eventId_slug: {
            eventId: supportCase.eventId,
            slug: effects.targetQueueSlug,
          },
        },
        select: { id: true },
      });
      if (target && target.id !== supportCase.queueId) {
        updates.queueId = target.id;
      }
    }
    if (Object.keys(updates).length > 0) {
      await prisma.supportCase.update({
        where: { id: supportCase.id },
        data: updates,
      });
    }
    results.keywords = {
      applied: effects.appliedRuleCount,
      priority: effects.priority,
      targetQueueSlug: effects.targetQueueSlug,
    };
  } else {
    results.keywords = { applied: 0 };
  }

  // ── New-case notify ──────────────────────────────────────────────────────
  if (data.isNewCase) {
    const channels = await notifySupportChannels({
      eventId: supportCase.eventId,
      eventName: supportCase.event.name,
      caseId: supportCase.id,
      caseNumber: supportCase.number,
      queueName: supportCase.queue.name,
      subject: data.subject || supportCase.subject,
      fromEmail: data.fromEmail || supportCase.fromEmail,
      priority: priorityForNotify,
      kind: 'new_case',
    });
    const owner = await notifyQueueOwnerEmail({
      ownerEmail: queueCfg.ownerEmail,
      eventName: supportCase.event.name,
      caseNumber: supportCase.number,
      queueName: supportCase.queue.name,
      subject: data.subject || supportCase.subject,
      fromEmail: data.fromEmail || supportCase.fromEmail,
      kind: 'new_case',
      caseId: supportCase.id,
    });
    results.newCaseNotify = { channels, owner };

    // ── Auto-ack (first inbound of new case only) ──────────────────────────
    const autoAck = await sendSupportAutoAck({
      caseId: supportCase.id,
      caseNumber: supportCase.number,
      eventId: supportCase.eventId,
      eventName: supportCase.event.name,
      queueName: supportCase.queue.name,
      queueInboundAddress: supportCase.queue.inboundAddress,
      eventSupportEmail: supportCase.event.supportEmail,
      toEmail: data.fromEmail || supportCase.fromEmail,
      subject: data.subject || supportCase.subject,
      inReplyToMessageId: data.messageId,
      autoAckEnabled: queueCfg.autoAckEnabled,
      autoAckTemplate: queueCfg.autoAckTemplate,
      isNewCase: true,
      headers: data.headers,
    });
    results.autoAck = autoAck;
  } else {
    results.newCaseNotify = { skipped: true, reason: 'not_new_case' };
    results.autoAck = { sent: false, reason: 'not_new_case' };
  }

  // #890: email assignee on new inbound (not new-case channel alerts)
  if (supportCase.assigneeClerkId) {
    const { notifyAssigneeOfInbound } = await import(
      '@/lib/support/case-notifications'
    );
    await notifyAssigneeOfInbound({
      eventId: supportCase.eventId,
      eventSlug: supportCase.event.slug,
      eventName: supportCase.event.name,
      caseId: supportCase.id,
      caseNumber: supportCase.number,
      caseSubject: data.subject || supportCase.subject,
      queueId: supportCase.queue.id,
      assigneeClerkId: supportCase.assigneeClerkId,
      messageId: data.messageId,
    });
    results.assigneeInboundNotify = { attempted: true };
  } else {
    results.assigneeInboundNotify = { skipped: true, reason: 'unassigned' };
  }

  return results;
}

/**
 * Scan OPEN cases for SLA breaches; alert once per case.
 */
export async function runSlaBreachScan(now = new Date()): Promise<{
  considered: number;
  breached: number;
  alerted: number;
}> {
  const openCases = await prisma.supportCase.findMany({
    where: {
      status: 'OPEN',
      firstResponseAt: null,
      queue: { slaMinutes: { not: null, gt: 0 } },
    },
    select: {
      id: true,
      number: true,
      status: true,
      createdAt: true,
      firstResponseAt: true,
      fromEmail: true,
      subject: true,
      priority: true,
      eventId: true,
      event: { select: { name: true, supportEmail: true } },
      queue: {
        select: {
          name: true,
          slug: true,
          slaMinutes: true,
        },
      },
    },
    take: 500,
    orderBy: { createdAt: 'asc' },
  });

  let breached = 0;
  let alerted = 0;

  for (const c of openCases) {
    const already = await hasSlaBreachDomainEvent(c.id);
    const decision = evaluateSlaBreach({
      status: c.status,
      createdAt: c.createdAt,
      firstResponseAt: c.firstResponseAt,
      slaMinutes: c.queue.slaMinutes,
      now,
      alreadyAlerted: already,
    });
    if (!decision.breach) continue;
    breached += 1;

    const claim = await claimSlaBreachDomainEvent({
      eventId: c.eventId,
      caseId: c.id,
      caseNumber: c.number,
      overdueMinutes: decision.overdueMinutes,
    });
    if (!claim.claimed) continue;

    const config = await loadWorkflowConfig(c.eventId);
    const queueCfg = resolveQueueWorkflowConfig({
      config,
      queueSlug: c.queue.slug,
      eventSupportEmail: c.event.supportEmail,
    });
    if (!queueCfg.enabled) continue;

    await notifySupportChannels({
      eventId: c.eventId,
      eventName: c.event.name,
      caseId: c.id,
      caseNumber: c.number,
      queueName: c.queue.name,
      subject: c.subject,
      fromEmail: c.fromEmail,
      priority: c.priority,
      kind: 'sla_breach',
      overdueMinutes: decision.overdueMinutes,
    });
    await notifyQueueOwnerEmail({
      ownerEmail: queueCfg.ownerEmail,
      eventName: c.event.name,
      caseNumber: c.number,
      queueName: c.queue.name,
      subject: c.subject,
      fromEmail: c.fromEmail,
      kind: 'sla_breach',
      caseId: c.id,
    });
    alerted += 1;
  }

  return { considered: openCases.length, breached, alerted };
}

/**
 * Scan PENDING cases for idle nudge / auto-close.
 */
export async function runIdleCaseScan(now = new Date()): Promise<{
  considered: number;
  nudged: number;
  closed: number;
}> {
  const pending = await prisma.supportCase.findMany({
    where: { status: 'PENDING' },
    select: {
      id: true,
      number: true,
      status: true,
      eventId: true,
      fromEmail: true,
      subject: true,
      event: { select: { name: true, supportEmail: true } },
      queue: {
        select: { name: true, slug: true, inboundAddress: true },
      },
      messages: {
        where: { direction: 'INBOUND' },
        select: { createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 1,
      },
    },
    take: 500,
    orderBy: { updatedAt: 'asc' },
  });

  let nudged = 0;
  let closed = 0;

  for (const c of pending) {
    const lastInboundAt = c.messages[0]?.createdAt;
    if (!lastInboundAt) {
      // No inbound history — do not mass-nudge/close.
      continue;
    }

    const config = await loadWorkflowConfig(c.eventId);
    const queueCfg = resolveQueueWorkflowConfig({
      config,
      queueSlug: c.queue.slug,
      eventSupportEmail: c.event.supportEmail,
    });
    if (!queueCfg.enabled) continue;

    const alreadyNudged = await hasIdleNudgeEvent(c.id);
    const decision = evaluateIdleCase({
      status: c.status,
      lastInboundAt,
      now,
      idleNudgeDays: queueCfg.idleNudgeDays,
      idleAutoCloseDays: queueCfg.idleAutoCloseDays,
      alreadyNudged,
    });

    if (decision.action === 'none') continue;

    if (decision.action === 'auto_close') {
      // Re-check immediately before close so a concurrent customer reply wins.
      const fresh = await prisma.supportCase.findFirst({
        where: { id: c.id, status: 'PENDING' },
        select: {
          messages: {
            where: { direction: 'INBOUND' },
            select: { createdAt: true },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      });
      const freshInbound = fresh?.messages[0]?.createdAt?.getTime();
      if (
        !fresh ||
        freshInbound == null ||
        freshInbound !== lastInboundAt.getTime()
      ) {
        // Customer replied or status changed mid-scan — do not close.
        continue;
      }

      const closedRows = await prisma.supportCase.updateMany({
        where: { id: c.id, status: 'PENDING' },
        data: {
          status: 'CLOSED',
          resolvedAt: now,
        },
      });
      if (closedRows.count === 0) continue;

      await prisma.domainEvent.create({
        data: {
          eventId: c.eventId,
          name: 'support.idle_autoclose',
          actorType: 'SYSTEM',
          dispatchedAt: now,
          payload: {
            caseId: c.id,
            caseNumber: c.number,
            idleDays: decision.idleDays,
            idempotencyKey: `${idleNudgeIdempotencyKey(c.id)}:close`,
          },
        },
      });
      closed += 1;
      continue;
    }

    // Claim nudge first so concurrent crons do not double-notify.
    await prisma.domainEvent.create({
      data: {
        eventId: c.eventId,
        name: IDLE_NUDGE_DOMAIN_EVENT,
        actorType: 'SYSTEM',
        dispatchedAt: now,
        payload: {
          caseId: c.id,
          caseNumber: c.number,
          idleDays: decision.idleDays,
          idempotencyKey: idleNudgeIdempotencyKey(c.id),
        },
      },
    });

    await notifySupportChannels({
      eventId: c.eventId,
      eventName: c.event.name,
      caseId: c.id,
      caseNumber: c.number,
      queueName: c.queue.name,
      subject: c.subject,
      fromEmail: c.fromEmail,
      kind: 'idle_nudge',
      idleDays: decision.idleDays,
    });

    await notifyQueueOwnerEmail({
      ownerEmail: queueCfg.ownerEmail,
      eventName: c.event.name,
      caseNumber: c.number,
      queueName: c.queue.name,
      subject: c.subject,
      fromEmail: c.fromEmail,
      kind: 'idle_nudge',
      caseId: c.id,
    });

    nudged += 1;
  }

  return { considered: pending.length, nudged, closed };
}

async function hasIdleNudgeEvent(caseId: string): Promise<boolean> {
  const rows = await prisma.domainEvent.findMany({
    where: { name: IDLE_NUDGE_DOMAIN_EVENT },
    select: { payload: true },
    orderBy: { createdAt: 'desc' },
    take: 500,
  });
  for (const row of rows) {
    const p = row.payload as { caseId?: string } | null;
    if (p?.caseId === caseId) return true;
  }
  return false;
}
