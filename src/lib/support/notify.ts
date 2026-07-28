/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

/**
 * Support-desk channel + owner email notifications (#879).
 *
 * Reuses SlackDelivery / DiscordDelivery claim tables for idempotency.
 *
 * Schema note: SlackTrigger / DiscordTrigger enums do not yet include a
 * SUPPORT_* value (schema frozen for this PR). Deliveries are stored with
 * trigger ANNOUNCEMENT so the enum column is valid; the claim key is always
 * support-scoped (`support-case-new:…`, `support-sla-breach:…`). Delivery
 * runs when the integration is **enabled**, without requiring ANNOUNCEMENT
 * to be checked in the organizer trigger list — support ops alerts should
 * not depend on marketing announcement settings.
 */

import type { DiscordTrigger, SlackTrigger } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  claimDiscordDelivery,
} from '@/lib/integrations/discord-notifications';
import {
  sendDiscordMessage,
  type DiscordMessageInput,
  type SendDiscordResult,
} from '@/lib/integrations/discord';
import {
  claimSlackDelivery,
} from '@/lib/integrations/slack-notifications';
import {
  sendSlackMessage,
  type SendSlackResult,
  type SlackMessageInput,
} from '@/lib/integrations/slack';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import { openSecret, SECRET_AAD } from '@/lib/secrets-encryption';
import {
  newCaseNotifyIdempotencyKey,
  slaBreachIdempotencyKey,
} from '@/lib/support/rules';

/** Stored enum value until schema adds SUPPORT_CASE / SUPPORT_SLA. */
const SUPPORT_DELIVERY_TRIGGER = 'ANNOUNCEMENT' as SlackTrigger & DiscordTrigger;

const slackClaimStore = {
  async create(input: {
    eventId: string;
    integrationId: string;
    trigger: SlackTrigger;
    idempotencyKey: string;
    claimedAt: Date;
  }) {
    return prisma.slackDelivery.create({
      data: {
        eventId: input.eventId,
        integrationId: input.integrationId,
        trigger: input.trigger,
        idempotencyKey: input.idempotencyKey,
        claimedAt: input.claimedAt,
      },
      select: { id: true },
    });
  },
  async reclaimFailed(input: {
    eventId: string;
    idempotencyKey: string;
    claimedAt: Date;
  }) {
    const result = await prisma.slackDelivery.updateMany({
      where: {
        eventId: input.eventId,
        idempotencyKey: input.idempotencyKey,
        status: 'FAILED',
      },
      data: {
        status: 'PENDING',
        attempts: { increment: 1 },
        claimedAt: input.claimedAt,
        sentAt: null,
        lastError: null,
      },
    });
    return result.count;
  },
  async findId(input: { eventId: string; idempotencyKey: string }) {
    const delivery = await prisma.slackDelivery.findUnique({
      where: {
        eventId_idempotencyKey: {
          eventId: input.eventId,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: { id: true },
    });
    return delivery?.id ?? null;
  },
};

const discordClaimStore = {
  async create(input: {
    eventId: string;
    integrationId: string;
    trigger: DiscordTrigger;
    idempotencyKey: string;
    claimedAt: Date;
  }) {
    return prisma.discordDelivery.create({
      data: {
        eventId: input.eventId,
        integrationId: input.integrationId,
        trigger: input.trigger,
        idempotencyKey: input.idempotencyKey,
        claimedAt: input.claimedAt,
      },
      select: { id: true },
    });
  },
  async reclaimFailed(input: {
    eventId: string;
    idempotencyKey: string;
    claimedAt: Date;
  }) {
    const result = await prisma.discordDelivery.updateMany({
      where: {
        eventId: input.eventId,
        idempotencyKey: input.idempotencyKey,
        status: 'FAILED',
      },
      data: {
        status: 'PENDING',
        attempts: { increment: 1 },
        claimedAt: input.claimedAt,
        sentAt: null,
        lastError: null,
      },
    });
    return result.count;
  },
  async findId(input: { eventId: string; idempotencyKey: string }) {
    const delivery = await prisma.discordDelivery.findUnique({
      where: {
        eventId_idempotencyKey: {
          eventId: input.eventId,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: { id: true },
    });
    return delivery?.id ?? null;
  },
};

async function deliverSupportSlack(input: {
  eventId: string;
  idempotencyKey: string;
  message: SlackMessageInput;
}): Promise<SendSlackResult & { duplicate?: boolean }> {
  try {
    const integration = await prisma.slackIntegration.findUnique({
      where: { eventId: input.eventId },
      select: { id: true, webhookUrl: true, enabled: true },
    });
    if (!integration || !integration.enabled) {
      return {
        success: false,
        skipped: true,
        error: 'Slack integration not enabled',
      };
    }

    const claim = await claimSlackDelivery(slackClaimStore, {
      eventId: input.eventId,
      integrationId: integration.id,
      trigger: SUPPORT_DELIVERY_TRIGGER,
      idempotencyKey: input.idempotencyKey,
    });
    if (!claim.claimed) {
      return { success: false, skipped: true, duplicate: true };
    }

    let webhookUrl: string | null;
    try {
      webhookUrl = openSecret(
        integration.webhookUrl,
        SECRET_AAD.SLACK_WEBHOOK_URL
      );
    } catch {
      return {
        success: false,
        error: 'Stored Slack webhook could not be decrypted',
      };
    }

    const result = await sendSlackMessage({ webhookUrl, message: input.message });
    const status = result.success ? 'SENT' : 'FAILED';
    const error = result.success
      ? null
      : (result.error ?? 'Slack delivery failed').slice(0, 200);
    await prisma.slackDelivery.updateMany({
      where: { id: claim.deliveryId, status: 'PENDING' },
      data: {
        status,
        sentAt: result.success ? new Date() : null,
        lastError: error,
      },
    });
    return result;
  } catch {
    return { success: false, error: 'Slack delivery bookkeeping failed' };
  }
}

async function deliverSupportDiscord(input: {
  eventId: string;
  idempotencyKey: string;
  message: DiscordMessageInput;
}): Promise<SendDiscordResult & { duplicate?: boolean }> {
  try {
    const integration = await prisma.discordIntegration.findUnique({
      where: { eventId: input.eventId },
      select: { id: true, webhookUrl: true, enabled: true },
    });
    if (!integration || !integration.enabled) {
      return {
        success: false,
        skipped: true,
        error: 'Discord integration not enabled',
      };
    }

    const claim = await claimDiscordDelivery(discordClaimStore, {
      eventId: input.eventId,
      integrationId: integration.id,
      trigger: SUPPORT_DELIVERY_TRIGGER,
      idempotencyKey: input.idempotencyKey,
    });
    if (!claim.claimed) {
      return { success: false, skipped: true, duplicate: true };
    }

    let webhookUrl: string | null;
    try {
      webhookUrl = openSecret(
        integration.webhookUrl,
        SECRET_AAD.DISCORD_WEBHOOK_URL
      );
    } catch {
      return {
        success: false,
        error: 'Stored Discord webhook could not be decrypted',
      };
    }

    const result = await sendDiscordMessage({
      webhookUrl,
      message: input.message,
    });
    const status = result.success ? 'SENT' : 'FAILED';
    const error = result.success
      ? null
      : (result.error ?? 'Discord delivery failed').slice(0, 200);
    await prisma.discordDelivery.updateMany({
      where: { id: claim.deliveryId, status: 'PENDING' },
      data: {
        status,
        sentAt: result.success ? new Date() : null,
        lastError: error,
      },
    });
    return result;
  } catch {
    return { success: false, error: 'Discord delivery bookkeeping failed' };
  }
}

export type SupportNotifyKind = 'new_case' | 'sla_breach' | 'idle_nudge';

export type SupportCaseNotifyInput = {
  eventId: string;
  eventName: string;
  caseId: string;
  caseNumber: number;
  queueName: string;
  subject: string;
  fromEmail: string;
  priority?: string;
  kind: SupportNotifyKind;
  overdueMinutes?: number;
  idleDays?: number;
};

function channelIdempotencyKey(
  kind: SupportNotifyKind,
  caseId: string
): string {
  if (kind === 'sla_breach') return slaBreachIdempotencyKey(caseId);
  if (kind === 'idle_nudge') return `support-idle-nudge:${caseId}`;
  return newCaseNotifyIdempotencyKey(caseId);
}

/**
 * Notify Slack + Discord for a support case lifecycle event.
 * Idempotent per (eventId, kind, caseId) via delivery claim keys.
 */
export async function notifySupportChannels(
  input: SupportCaseNotifyInput
): Promise<{ slack: SendSlackResult; discord: SendDiscordResult }> {
  const caseToken = `[CASE-${input.caseNumber}]`;
  const idempotencyKey = channelIdempotencyKey(input.kind, input.caseId);

  let title: string;
  let body: string;
  if (input.kind === 'sla_breach') {
    title = `SLA breach ${caseToken}`;
    body =
      `Case ${caseToken} is past its first-response SLA` +
      (input.overdueMinutes != null
        ? ` (overdue ~${input.overdueMinutes} min).`
        : '.');
  } else if (input.kind === 'idle_nudge') {
    title = `Idle case ${caseToken}`;
    body =
      `Case ${caseToken} has had no inbound reply` +
      (input.idleDays != null ? ` for ~${input.idleDays} day(s).` : '.');
  } else {
    title = `New support case ${caseToken}`;
    body = `New case from ${input.fromEmail}`;
  }

  const details = [
    { label: 'Queue', value: input.queueName },
    { label: 'From', value: input.fromEmail },
    { label: 'Subject', value: input.subject || '(no subject)' },
    ...(input.priority
      ? [{ label: 'Priority', value: input.priority }]
      : []),
  ];

  const message = {
    eventName: input.eventName,
    title,
    body,
    details,
  };

  const [slack, discord] = await Promise.all([
    deliverSupportSlack({
      eventId: input.eventId,
      idempotencyKey,
      message,
    }),
    deliverSupportDiscord({
      eventId: input.eventId,
      idempotencyKey,
      message,
    }),
  ]);

  return { slack, discord };
}

/**
 * Optional email to the queue owner (or Event.supportEmail fallback).
 * Best-effort; never throws to the caller.
 */
export async function notifyQueueOwnerEmail(input: {
  ownerEmail: string | null | undefined;
  eventName: string;
  caseNumber: number;
  queueName: string;
  subject: string;
  fromEmail: string;
  kind: SupportNotifyKind;
  caseId: string;
}): Promise<{ sent: boolean; reason?: string }> {
  const to = input.ownerEmail?.trim().toLowerCase();
  if (!to) return { sent: false, reason: 'no_owner_email' };
  if (!isResendConfigured()) {
    return { sent: false, reason: 'resend_unconfigured' };
  }

  const caseToken = `[CASE-${input.caseNumber}]`;
  const subject =
    input.kind === 'sla_breach'
      ? `[SLA] ${caseToken} ${input.eventName}`
      : input.kind === 'idle_nudge'
        ? `[Idle] ${caseToken} ${input.eventName}`
        : `[Support] ${caseToken} ${input.eventName}`;

  const lead =
    input.kind === 'sla_breach'
      ? 'A support case is past its first-response SLA.'
      : input.kind === 'idle_nudge'
        ? 'A support case is idle with no recent inbound reply.'
        : 'A new support case was opened.';

  const text = [
    lead,
    '',
    `Event: ${input.eventName}`,
    `Case: ${caseToken}`,
    `Queue: ${input.queueName}`,
    `From: ${input.fromEmail}`,
    `Subject: ${input.subject || '(no subject)'}`,
  ].join('\n');

  const html = `<p>${escapeHtml(lead)}</p>
<ul>
<li><strong>Event:</strong> ${escapeHtml(input.eventName)}</li>
<li><strong>Case:</strong> ${escapeHtml(caseToken)}</li>
<li><strong>Queue:</strong> ${escapeHtml(input.queueName)}</li>
<li><strong>From:</strong> ${escapeHtml(input.fromEmail)}</li>
<li><strong>Subject:</strong> ${escapeHtml(input.subject || '(no subject)')}</li>
</ul>`;

  try {
    const result = await sendEmail({
      to,
      subject,
      html,
      text,
      idempotencyKey: `support-owner-${input.kind}-${input.caseId}`,
    });
    if (!result.success) {
      return {
        sent: false,
        reason: 'skipped' in result && result.skipped ? 'skipped' : 'send_failed',
      };
    }
    return { sent: true };
  } catch {
    return { sent: false, reason: 'send_error' };
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * True when a Slack/Discord delivery row already exists for this SLA key
 * (SENT, PENDING, FAILED, or SKIPPED). Used so cron re-runs stay idempotent
 * even when channel delivery was skipped (no Slack configured).
 */
export async function hasSupportDeliveryClaim(input: {
  eventId: string;
  idempotencyKey: string;
}): Promise<boolean> {
  const [slack, discord] = await Promise.all([
    prisma.slackDelivery.findUnique({
      where: {
        eventId_idempotencyKey: {
          eventId: input.eventId,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: { id: true },
    }),
    prisma.discordDelivery.findUnique({
      where: {
        eventId_idempotencyKey: {
          eventId: input.eventId,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: { id: true },
    }),
  ]);
  return Boolean(slack || discord);
}

/**
 * Record an SLA-breach DomainEvent so cron stays idempotent even when both
 * Slack and Discord are disabled (no delivery claim row would be written).
 * Not transactionally unique (DomainEvent has no caseId unique index) — call
 * only after `hasSlaBreachDomainEvent` returned false; rare double-claim is
 * still bounded by Slack/Discord delivery keys.
 */
export async function claimSlaBreachDomainEvent(input: {
  eventId: string;
  caseId: string;
  caseNumber: number;
  overdueMinutes: number;
}): Promise<{ claimed: boolean }> {
  const key = slaBreachIdempotencyKey(input.caseId);
  if (await hasSlaBreachDomainEvent(input.caseId)) {
    return { claimed: false };
  }

  await prisma.domainEvent.create({
    data: {
      eventId: input.eventId,
      name: 'support.sla_breach.alerted',
      actorType: 'SYSTEM',
      dispatchedAt: new Date(),
      payload: {
        caseId: input.caseId,
        caseNumber: input.caseNumber,
        overdueMinutes: input.overdueMinutes,
        idempotencyKey: key,
      },
    },
  });
  return { claimed: true };
}

export async function hasSlaBreachDomainEvent(caseId: string): Promise<boolean> {
  const key = slaBreachIdempotencyKey(caseId);
  // Bounded scan: SLA cron processes open cases; events are sparse.
  const rows = await prisma.domainEvent.findMany({
    where: { name: 'support.sla_breach.alerted' },
    select: { payload: true },
    orderBy: { createdAt: 'desc' },
    take: 500,
  });
  for (const row of rows) {
    const p = row.payload as { caseId?: string; idempotencyKey?: string } | null;
    if (p?.caseId === caseId || p?.idempotencyKey === key) return true;
  }
  return false;
}
