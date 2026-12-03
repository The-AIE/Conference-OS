/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

/**
 * Send a queue auto-ack only after the pure RFC 3834 eligibility and loop guards pass, using the
 * unique support-auto-ack/{caseId} message ID so concurrent P2002 collisions count as already sent.
 * Do not stamp firstResponseAt because that SLA timestamp is reserved for the first human organizer
 * reply.
 */

import { prisma } from '@/lib/db';
import { isResendConfigured, resolveDefaultFrom, sendEmail } from '@/lib/resend';
import {
  autoAckMessageId,
  evaluateAutoAckEligibility,
  type AutoAckHeaderInput,
} from '@/lib/support/rules';
import { formatCaseSubjectToken } from '@/lib/support/thread';
import { renderAutoAckTemplate } from '@/lib/support/workflow-config';
import { parseFromHeader } from '@/lib/support/parse';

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
    ? fromAddress.includes('<')
      ? fromAddress
      : `${input.eventName} Support <${fromAddress}>`
    : resolveDefaultFrom();
  const fromEmail = parseFromHeader(from).email;
  if (!fromEmail) return { sent: false, reason: 'resend_unconfigured' };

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
        fromEmail,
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
