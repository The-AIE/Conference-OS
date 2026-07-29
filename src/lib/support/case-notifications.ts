/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

/**
 * Internal organizer email notifications for support case collaboration (#890).
 * Recipients are ALWAYS event members (Clerk-linked organizers). Never the case requester.
 */

import { prisma } from '@/lib/db';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import { publicAppUrl } from '@/lib/public-app-url';
import { escapeHtml } from '@/lib/safe-html';

export {
  resolveMentionedClerkIds,
  renderNoteMarkdownLite,
} from '@/lib/support/case-notifications-core';

export type CaseNotifyKind = 'assigned' | 'inbound' | 'mention';

export type CaseNotifyInput = {
  eventId: string;
  eventSlug: string;
  eventName: string;
  caseId: string;
  caseNumber: number;
  caseSubject: string;
  queueId: string;
  /** Clerk user who performed the action — never notified. */
  actorClerkId: string | null;
  /** Primary recipient clerk id (assignee or mentioned user). */
  recipientClerkId: string;
  kind: CaseNotifyKind;
  /** Optional excerpt for mention body. */
  excerpt?: string | null;
  /** Override idempotency key (e.g. per inbound message id). */
  idempotencyKey?: string;
};

export async function notifyCaseCollaborator(
  input: CaseNotifyInput,
): Promise<{ sent: boolean; reason?: string }> {
  // Loop guard: never notify the actor about their own action
  if (input.actorClerkId && input.actorClerkId === input.recipientClerkId) {
    return { sent: false, reason: 'skip_actor' };
  }

  const queue = await prisma.supportQueue.findFirst({
    where: { id: input.queueId, eventId: input.eventId },
    select: { emailUpdatesEnabled: true, name: true },
  });
  if (!queue) return { sent: false, reason: 'queue_missing' };
  if (!queue.emailUpdatesEnabled) {
    return { sent: false, reason: 'email_updates_disabled' };
  }

  const member = await prisma.eventMember.findFirst({
    where: {
      eventId: input.eventId,
      status: 'ACTIVE',
      userId: input.recipientClerkId,
    },
    select: { email: true, userId: true },
  });
  if (!member?.email) return { sent: false, reason: 'no_member_email' };

  // Hard guard: recipient email must not be the case requester path —
  // we only load from eventMember, never from SupportCase.fromEmail.

  if (!isResendConfigured()) {
    return { sent: false, reason: 'resend_unconfigured' };
  }

  const caseToken = `[CASE-${input.caseNumber}]`;
  const caseUrl = publicAppUrl(
    `/organizer/events/${input.eventSlug}/support/cases/${input.caseId}`,
  );

  const lead =
    input.kind === 'assigned'
      ? 'You were assigned a support case.'
      : input.kind === 'inbound'
        ? 'New inbound message on a case assigned to you.'
        : 'You were mentioned in an internal note on a support case.';

  const subject =
    input.kind === 'assigned'
      ? `[Assigned] ${caseToken} ${input.eventName}`
      : input.kind === 'inbound'
        ? `[Inbound] ${caseToken} ${input.eventName}`
        : `[Mention] ${caseToken} ${input.eventName}`;

  const text = [
    lead,
    '',
    `Event: ${input.eventName}`,
    `Case: ${caseToken}`,
    `Queue: ${queue.name}`,
    `Subject: ${input.caseSubject || '(no subject)'}`,
    input.excerpt ? `Note: ${input.excerpt.slice(0, 280)}` : '',
    '',
    `Open case: ${caseUrl}`,
  ]
    .filter(Boolean)
    .join('\n');

  const html = `<p>${escapeHtml(lead)}</p>
<ul>
<li><strong>Event:</strong> ${escapeHtml(input.eventName)}</li>
<li><strong>Case:</strong> ${escapeHtml(caseToken)}</li>
<li><strong>Queue:</strong> ${escapeHtml(queue.name)}</li>
<li><strong>Subject:</strong> ${escapeHtml(input.caseSubject || '(no subject)')}</li>
</ul>
${
  input.excerpt
    ? `<p><strong>Note:</strong> ${escapeHtml(input.excerpt.slice(0, 280))}</p>`
    : ''
}
<p><a href="${escapeHtml(caseUrl)}">Open case in organizer</a></p>`;

  try {
    const result = await sendEmail({
      to: member.email.trim().toLowerCase(),
      subject,
      html,
      text,
      idempotencyKey:
        input.idempotencyKey ??
        `support-collab-${input.kind}-${input.caseId}-${input.recipientClerkId}`,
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

/**
 * Notify assignee of a new inbound message (best-effort).
 */
export async function notifyAssigneeOfInbound(input: {
  eventId: string;
  eventSlug: string;
  eventName: string;
  caseId: string;
  caseNumber: number;
  caseSubject: string;
  queueId: string;
  assigneeClerkId: string | null;
  messageId: string;
}): Promise<void> {
  if (!input.assigneeClerkId) return;
  await notifyCaseCollaborator({
    eventId: input.eventId,
    eventSlug: input.eventSlug,
    eventName: input.eventName,
    caseId: input.caseId,
    caseNumber: input.caseNumber,
    caseSubject: input.caseSubject,
    queueId: input.queueId,
    actorClerkId: null,
    recipientClerkId: input.assigneeClerkId,
    kind: 'inbound',
    idempotencyKey: `support-collab-inbound-${input.messageId}-${input.assigneeClerkId}`,
  }).catch(() => undefined);
}
