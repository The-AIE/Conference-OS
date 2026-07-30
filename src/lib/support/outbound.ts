/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

/**
 * Outbound support-desk replies (#878).
 *
 * Sends via Resend with In-Reply-To / References + [CASE-nnn] subject token so
 * the contact's mail client threads correctly and inbound can re-attach.
 * Stores OUTBOUND SupportCaseMessage and stamps firstResponseAt on first send.
 */

import { randomBytes } from 'node:crypto';
import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/resend';
import {
  MAX_REPLY_BODY,
  buildOutboundReplySubject,
  buildReferencesHeader,
  formatAngleMessageId,
  prepareOutboundBody,
} from '@/lib/support/outbound-core';
import { normalizeEmail, normalizeMessageId } from '@/lib/support/parse';

export type OutboundReplyInput = {
  caseId: string;
  eventId: string;
  /** Plain-text or simple HTML body from the organizer. */
  body: string;
  /** Clerk user id of the organizer sending the reply. */
  actorClerkId: string;
  /** Optional override of From display; defaults use queue inbound address. */
  fromName?: string | null;
  /**
   * #894 Stale-send guard: latest SupportCaseMessage.id the client had when
   * drafting. If a newer message exists, reject so the client can refresh.
   */
  expectedLastMessageId?: string | null;
  /**
   * #892 Reply-all (default true): To = requester, Cc = other participants.
   * false → To = requester only.
   */
  replyAll?: boolean;
};

export type OutboundReplyResult =
  | {
      ok: true;
      messageId: string;
      supportMessageId: string;
      resendEmailId: string | null;
      firstResponseStamped: boolean;
      subject: string;
    }
  | { ok: false; error: string; code: string };

export {
  buildOutboundReplySubject,
  buildReferencesHeader,
  formatAngleMessageId,
  prepareOutboundBody,
} from '@/lib/support/outbound-core';

/** Generate a stable unique RFC 5322 Message-ID for an outbound reply. */
export function generateOutboundMessageId(caseId: string): string {
  const rand = randomBytes(8).toString('hex');
  const safeCase = caseId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'case';
  return `support-${safeCase}-${rand}@conferenceos.app`;
}

/**
 * Send an outbound reply on a SupportCase and persist the message row.
 */
export async function sendSupportCaseReply(
  input: OutboundReplyInput
): Promise<OutboundReplyResult> {
  const body = (input.body ?? '').trim();
  if (!body) {
    return { ok: false, error: 'Reply body is required.', code: 'empty_body' };
  }
  if (body.length > MAX_REPLY_BODY) {
    return {
      ok: false,
      error: `Reply is too long (max ${MAX_REPLY_BODY} characters).`,
      code: 'body_too_long',
    };
  }

  const supportCase = await prisma.supportCase.findFirst({
    where: { id: input.caseId, eventId: input.eventId },
    select: {
      id: true,
      number: true,
      subject: true,
      fromEmail: true,
      fromName: true,
      firstResponseAt: true,
      status: true,
      queue: {
        select: {
          id: true,
          name: true,
          inboundAddress: true,
        },
      },
      event: {
        select: { id: true, name: true, slug: true },
      },
      messages: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          messageId: true,
          direction: true,
          createdAt: true,
        },
      },
    },
  });

  if (!supportCase) {
    return { ok: false, error: 'Case not found.', code: 'not_found' };
  }

  // #894 stale-send guard
  if (input.expectedLastMessageId !== undefined) {
    const latest = supportCase.messages[supportCase.messages.length - 1] as
      | { id?: string }
      | undefined;
    const latestId = latest?.id ?? null;
    const expected = input.expectedLastMessageId || null;
    if (latestId !== expected) {
      return {
        ok: false,
        error:
          'This case was updated while you were drafting. Review new messages, then send again.',
        code: 'stale_send',
      };
    }
  }

  const requester = normalizeEmail(supportCase.fromEmail);
  if (!requester) {
    return {
      ok: false,
      error: 'Case has no valid recipient email.',
      code: 'bad_recipient',
    };
  }

  // #892 reply-all recipients
  // #924: re-filter against current queue inbounds + event support email +
  // automation-sender guard (participant rows can go stale after capture).
  const replyAll = input.replyAll !== false;
  const [participants, queueRows, eventRow] = await Promise.all([
    prisma.supportCaseParticipant.findMany({
      where: { caseId: supportCase.id },
      select: { email: true },
    }),
    prisma.supportQueue.findMany({
      where: { eventId: input.eventId },
      select: { inboundAddress: true },
    }),
    prisma.event.findUnique({
      where: { id: input.eventId },
      select: { supportEmail: true },
    }),
  ]);
  const { buildReplyAllRecipients } = await import(
    '@/lib/support/participants'
  );
  const recipients = buildReplyAllRecipients({
    requesterEmail: requester,
    participants,
    replyAll,
    excludeEmails: [
      ...queueRows.map((q) => q.inboundAddress),
      eventRow?.supportEmail,
      supportCase.queue?.inboundAddress,
    ],
  });
  if (recipients.to.length === 0) {
    return {
      ok: false,
      error: 'Case has no valid recipient email.',
      code: 'bad_recipient',
    };
  }

  const lastMessage =
    supportCase.messages.length > 0
      ? supportCase.messages[supportCase.messages.length - 1]
      : null;
  const inReplyToRaw = lastMessage?.messageId ?? null;
  const inReplyToHeader = inReplyToRaw
    ? formatAngleMessageId(inReplyToRaw)
    : null;
  const referencesHeader = buildReferencesHeader(
    supportCase.messages.map((m) => m.messageId),
    inReplyToRaw
  );

  const outboundMessageId = generateOutboundMessageId(supportCase.id);
  const outboundAngle = formatAngleMessageId(outboundMessageId);
  const subject = buildOutboundReplySubject(
    supportCase.number,
    supportCase.subject
  );
  const prepared = prepareOutboundBody(body);

  const fromAddress =
    supportCase.queue.inboundAddress?.trim() ||
    process.env.SUPPORT_FROM_EMAIL?.trim() ||
    process.env.RESEND_FROM_EMAIL?.trim() ||
    'Conference OS Support <noreply@conferenceos.app>';
  const fromLabel =
    input.fromName?.trim() ||
    supportCase.queue.name ||
    supportCase.event.name;
  const from = fromAddress.includes('<')
    ? fromAddress
    : `${fromLabel} <${fromAddress}>`;

  const headers: Record<string, string> = {
    'Message-ID': outboundAngle,
  };
  if (inReplyToHeader) {
    headers['In-Reply-To'] = inReplyToHeader;
  }
  if (referencesHeader) {
    headers.References = referencesHeader;
  }

  const sendResult = await sendEmail({
    to: recipients.to,
    cc: recipients.cc.length > 0 ? recipients.cc : undefined,
    subject,
    html: prepared.html,
    text: prepared.bodyText || undefined,
    from,
    replyTo: supportCase.queue.inboundAddress?.trim() || undefined,
    headers,
    idempotencyKey: `support-reply-${supportCase.id}-${outboundMessageId}`,
  });

  if (!sendResult.success) {
    return {
      ok: false,
      error: sendResult.error || 'Failed to send email.',
      code: sendResult.code || 'send_failed',
    };
  }

  const resendEmailId =
    sendResult.data &&
    typeof sendResult.data === 'object' &&
    'id' in sendResult.data
      ? String((sendResult.data as { id: string }).id)
      : null;

  const stampFirst = !supportCase.firstResponseAt;
  const now = new Date();
  const storedToEmails = [...recipients.to, ...recipients.cc];

  const created = await prisma.$transaction(async (tx) => {
    const msg = await tx.supportCaseMessage.create({
      data: {
        caseId: supportCase.id,
        direction: 'OUTBOUND',
        messageId: normalizeMessageId(outboundMessageId) ?? outboundMessageId,
        inReplyTo: inReplyToRaw ? normalizeMessageId(inReplyToRaw) : null,
        referencesHeader: referencesHeader,
        fromEmail:
          normalizeEmail(
            fromAddress.includes('<')
              ? fromAddress.replace(/^.*<([^>]+)>.*$/, '$1')
              : fromAddress
          ) ?? 'noreply@conferenceos.app',
        toEmails: storedToEmails,
        subject,
        bodyText: prepared.bodyText,
        bodyHtmlSanitized: prepared.bodyHtmlSanitized,
        resendEmailId,
      },
      select: { id: true, messageId: true },
    });

    await tx.supportCase.update({
      where: { id: supportCase.id },
      data: {
        ...(stampFirst ? { firstResponseAt: now } : {}),
        updatedAt: now,
      },
    });

    return msg;
  });

  return {
    ok: true,
    messageId: created.messageId,
    supportMessageId: created.id,
    resendEmailId,
    firstResponseStamped: stampFirst,
    subject,
  };
}
