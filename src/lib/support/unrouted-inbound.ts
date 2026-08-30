/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { resolveCrmLinkForSender } from '@/lib/support/crm-link';
import {
  createCaseWithNumberRetry,
  isPrismaUniqueConflict,
} from '@/lib/support/case-number';
import { getSponsorsQueueId } from '@/lib/support/cross-event-routing';
import { SPONSORS_QUEUE_SLUG } from '@/lib/support/defaults';
import { getNewCasePriorityForQueue } from '@/lib/support/queues';
import type { StoredAttachmentRef } from '@/lib/support/attachments';

export type UnroutedInboundPayload = {
  fromEmail: string;
  fromName: string | null;
  toEmails: string[];
  subject: string;
  bodyText: string | null;
  bodyHtmlSanitized: string | null;
  messageId: string;
  inReplyTo: string | null;
  referencesHeader: string | null;
  attachmentsJson: StoredAttachmentRef[] | undefined;
  resendEmailId: string | null;
  webhook?: unknown;
};

export type HoldUnroutedResult =
  | { outcome: 'held'; id: string; messageId: string; reason: string }
  | { outcome: 'duplicate'; id: string; messageId: string; caseId?: string | null };

export async function findUnroutedByMessageId(messageId: string) {
  return prisma.unroutedInboundEmail.findUnique({
    where: { messageId },
    select: {
      id: true,
      messageId: true,
      resolvedAt: true,
      resolvedCaseId: true,
    },
  });
}

export async function holdUnroutedInboundEmail(input: {
  fromEmail: string;
  toEmail: string;
  subject: string;
  messageId: string;
  reason: string;
  payload: UnroutedInboundPayload;
}): Promise<HoldUnroutedResult> {
  try {
    const row = await prisma.unroutedInboundEmail.create({
      data: {
        fromEmail: input.fromEmail,
        toEmail: input.toEmail,
        subject: input.subject,
        messageId: input.messageId,
        reason: input.reason,
        rawPayload: input.payload as Prisma.InputJsonValue,
      },
      select: { id: true, messageId: true },
    });
    return {
      outcome: 'held',
      id: row.id,
      messageId: row.messageId,
      reason: input.reason,
    };
  } catch (err) {
    if (!isPrismaUniqueConflict(err)) throw err;
    const existing = await findUnroutedByMessageId(input.messageId);
    return {
      outcome: 'duplicate',
      id: existing?.id ?? '',
      messageId: input.messageId,
      caseId: existing?.resolvedCaseId ?? null,
    };
  }
}

function asPayload(raw: unknown): UnroutedInboundPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.fromEmail !== 'string' || typeof o.messageId !== 'string') {
    return null;
  }
  const toEmails = Array.isArray(o.toEmails)
    ? o.toEmails.filter((x): x is string => typeof x === 'string')
    : [];
  return {
    fromEmail: o.fromEmail,
    fromName: typeof o.fromName === 'string' ? o.fromName : null,
    toEmails,
    subject: typeof o.subject === 'string' ? o.subject : '(no subject)',
    bodyText: typeof o.bodyText === 'string' ? o.bodyText : null,
    bodyHtmlSanitized:
      typeof o.bodyHtmlSanitized === 'string' ? o.bodyHtmlSanitized : null,
    messageId: o.messageId,
    inReplyTo: typeof o.inReplyTo === 'string' ? o.inReplyTo : null,
    referencesHeader:
      typeof o.referencesHeader === 'string' ? o.referencesHeader : null,
    attachmentsJson: Array.isArray(o.attachmentsJson)
      ? (o.attachmentsJson as StoredAttachmentRef[])
      : undefined,
    resendEmailId: typeof o.resendEmailId === 'string' ? o.resendEmailId : null,
  };
}

/**
 * Promote a held inbound into a real SupportCase on the chosen event's
 * Sponsors queue. Uses the normal case-number allocator.
 */
export async function resolveUnroutedInboundToEvent(input: {
  unroutedId: string;
  destinationEventId: string;
}): Promise<
  | { ok: true; caseId: string; caseNumber: number; eventSlug: string }
  | { ok: false; error: string }
> {
  const held = await prisma.unroutedInboundEmail.findUnique({
    where: { id: input.unroutedId },
  });
  if (!held) return { ok: false, error: 'Held inbound not found' };
  if (held.resolvedAt || held.resolvedCaseId) {
    return { ok: false, error: 'Already assigned to an event' };
  }

  const event = await prisma.event.findUnique({
    where: { id: input.destinationEventId },
    select: { id: true, slug: true },
  });
  if (!event) return { ok: false, error: 'Event not found' };

  const queueId = await getSponsorsQueueId(event.id, event.slug);
  if (!queueId) return { ok: false, error: 'Sponsors queue not found' };

  const payload = asPayload(held.rawPayload);
  if (!payload) return { ok: false, error: 'Held inbound payload is invalid' };

  const crm = await resolveCrmLinkForSender({
    eventId: event.id,
    fromEmail: payload.fromEmail,
  });
  const priority = await getNewCasePriorityForQueue(queueId);

  try {
    const created = await prisma.$transaction(async (tx) => {
      const fresh = await tx.unroutedInboundEmail.findUnique({
        where: { id: held.id },
        select: { resolvedAt: true, resolvedCaseId: true },
      });
      if (fresh?.resolvedAt || fresh?.resolvedCaseId) {
        throw new Error('ALREADY_RESOLVED');
      }
      const caseRow = await createCaseWithNumberRetry(
        {
          eventId: event.id,
          queueId,
          subject: payload.subject,
          fromEmail: payload.fromEmail,
          fromName: payload.fromName,
          priority,
          subjectKind: crm?.subjectKind ?? null,
          subjectId: crm?.subjectId ?? null,
          message: {
            messageId: payload.messageId,
            inReplyTo: payload.inReplyTo,
            referencesHeader: payload.referencesHeader,
            fromEmail: payload.fromEmail,
            toEmails: payload.toEmails,
            subject: payload.subject,
            bodyText: payload.bodyText,
            bodyHtmlSanitized: payload.bodyHtmlSanitized,
            attachmentsJson: payload.attachmentsJson,
            resendEmailId: payload.resendEmailId,
          },
        },
        tx,
      );
      await tx.unroutedInboundEmail.update({
        where: { id: held.id },
        data: {
          resolvedAt: new Date(),
          resolvedCaseId: caseRow.id,
        },
      });
      return caseRow;
    });
    return {
      ok: true,
      caseId: created.id,
      caseNumber: created.number,
      eventSlug: event.slug,
    };
  } catch (err) {
    if (err instanceof Error && err.message === 'ALREADY_RESOLVED') {
      return { ok: false, error: 'Already assigned to an event' };
    }
    if (isPrismaUniqueConflict(err)) {
      return { ok: false, error: 'Duplicate message already stored as a case' };
    }
    throw err;
  }
}

/** Demo-mode access filter — same boundary as /organizer/events. */
export function sponsorsInboxEventAccessWhere(
  demoOnly: boolean,
): Prisma.EventWhereInput | undefined {
  return demoOnly ? { demoMode: true } : undefined;
}

/** Sponsors-queue cases the all-events inbox may list under the existing admin/demo boundary. */
export function allEventsSponsorsCaseWhere(
  demoOnly: boolean,
): Prisma.SupportCaseWhereInput {
  return {
    queue: { slug: SPONSORS_QUEUE_SLUG },
    event: sponsorsInboxEventAccessWhere(demoOnly),
  };
}
