/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

/**
 * Per-queue auto-ack on first inbound (#879).
 *
 * Loop-guard policy is documented in `rules.ts` (RFC 3834). This module only
 * performs the side effects after pure eligibility returns ok.
 *
 * Idempotency: SupportCaseMessage.messageId = `support-auto-ack/{caseId}`
 * (UNIQUE). Concurrent sends collide on P2002 and treat as already-sent.
 *
 * Does NOT stamp firstResponseAt — that field is reserved for a human
 * organizer's first OUTBOUND reply (SLA clock).
 */

import { prisma } from '@/lib/db';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import {
  autoAckMessageId,
  evaluateAutoAckEligibility,
  type AutoAckHeaderInput,
} from '@/lib/support/rules';
import { formatCaseSubjectToken } from '@/lib/support/thread';
import { renderAutoAckTemplate } from '@/lib/support/workflow-config';

export type SendAutoAckInput = {
  caseId: string;
  caseNumber: number;
  eventId: string;
  eventName: string;
  queueName: string;
  /** Mailbox used as From / Reply-To when present. */
  queueInboundAddress: string | null;
  eventSupportEmail: string | null;
  toEmail: string;
  subject: string;
  /** Inbound Message-ID for In-Reply-To threading (normalized, no brackets). */
  inReplyToMessageId: string;
  autoAckEnabled: boolean;
  autoAckTemplate: string;
  isNewCase: boolean;
  headers?: AutoAckHeaderInput | null;
};

export type SendAutoAckResult =
  | { sent: true; messageId: string }
  | { sent: false; reason: string };

export async function sendSupportAutoAck(
  input: SendAutoAckInput
): Promise<SendAutoAckResult> {
  const messageId = autoAckMessageId(input.caseId);

  const existing = await prisma.supportCaseMessage.findUnique({
    where: { messageId },
    select: { id: true },
  });

  const eligibility = evaluateAutoAckEligibility({
    fromEmail: input.toEmail,
    headers: input.headers,
    isNewCase: input.isNewCase,
    alreadyAutoAcked: Boolean(existing),
    autoAckEnabled: input.autoAckEnabled,
  });
  if (!eligibility.ok) {
    return { sent: false, reason: eligibility.reason };
  }

  if (!isResendConfigured()) {
    return { sent: false, reason: 'resend_unconfigured' };
  }

  const caseToken = formatCaseSubjectToken(input.caseNumber);
  const bodyText = renderAutoAckTemplate(input.autoAckTemplate, {
    caseNumber: input.caseNumber,
    eventName: input.eventName,
    queueName: input.queueName,
    subject: input.subject,
  });
  const bodyHtml = `<p>${bodyText
    .split('\n')
    .map((line) => escapeHtml(line) || '<br/>')
    .join('<br/>')}</p>`;

  const fromAddress =
    input.queueInboundAddress?.trim() ||
    input.eventSupportEmail?.trim() ||
    null;
  const from = fromAddress
    ? `${input.eventName} Support <${fromAddress}>`
    : undefined;

  const replySubject = input.subject
    .toLowerCase()
    .startsWith('re:')
    ? ensureCaseTokenInSubject(input.subject, caseToken)
    : ensureCaseTokenInSubject(`Re: ${input.subject}`, caseToken);

  const delivery = await sendEmail({
    to: input.toEmail,
    subject: replySubject,
    html: bodyHtml,
    text: bodyText,
    from,
    replyTo: fromAddress || undefined,
    idempotencyKey: messageId,
  });

  if (!delivery.success) {
    if ('skipped' in delivery && delivery.skipped) {
      return { sent: false, reason: 'resend_unconfigured' };
    }
    return { sent: false, reason: 'send_failed' };
  }

  try {
    await prisma.supportCaseMessage.create({
      data: {
        caseId: input.caseId,
        direction: 'OUTBOUND',
        messageId,
        inReplyTo: input.inReplyToMessageId || null,
        fromEmail: fromAddress?.toLowerCase() || 'noreply@conferenceos.app',
        toEmails: [input.toEmail.toLowerCase()],
        subject: replySubject,
        bodyText,
        bodyHtmlSanitized: bodyHtml,
      },
    });
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code: unknown }).code)
        : '';
    if (code === 'P2002') {
      // Concurrent auto-ack — email may have sent twice rarely; message is unique.
      return { sent: false, reason: 'already_auto_acked' };
    }
    throw err;
  }

  return { sent: true, messageId };
}

function ensureCaseTokenInSubject(subject: string, caseToken: string): string {
  if (subject.toUpperCase().includes(caseToken.toUpperCase())) return subject;
  return `${caseToken} ${subject}`.slice(0, 200);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
