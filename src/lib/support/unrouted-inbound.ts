/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { resolveCrmLinkForSender } from '@/lib/support/crm-link';
import {
  createCaseAtNumber,
  isPrismaUniqueConflict,
  nextCaseNumber,
  type CreateCaseWithNumberInput,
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

class PromotionRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PromotionRejectedError';
  }
}

/**
 * Promote a held inbound into a real SupportCase on the chosen event's
 * Sponsors queue. Uses the normal case-number allocator.
 *
 * Claim + case-create + resolvedCaseId-link are one interactive transaction
 * per attempt. A P2002 unique violation aborts the whole Postgres
 * transaction (including the claim), so the retry is a FRESH transaction —
 * never createCaseWithNumberRetry inside a still-open txn (that loop cannot
 * survive a P2002 that already aborted the transaction).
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

  const caseInput: CreateCaseWithNumberInput = {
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
  };

  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const created = await prisma.$transaction(async (tx) => {
        const claimed = await tx.unroutedInboundEmail.updateMany({
          where: {
            id: held.id,
            resolvedAt: null,
            resolvedCaseId: null,
          },
          data: { resolvedAt: new Date() },
        });
        if (claimed.count !== 1) {
          throw new PromotionRejectedError('Already assigned to an event');
        }

        const caseNumber = await nextCaseNumber(event.id, tx);
        const createdCase = await createCaseAtNumber(
          caseInput,
          caseNumber,
          tx,
        );
        await tx.unroutedInboundEmail.update({
          where: { id: held.id },
          data: { resolvedCaseId: createdCase.id },
        });
        return createdCase;
      });
      return {
        ok: true,
        caseId: created.id,
        caseNumber: created.number,
        eventSlug: event.slug,
      };
    } catch (err) {
      if (err instanceof PromotionRejectedError) {
        return { ok: false, error: err.message };
      }
      if (isPrismaUniqueConflict(err)) {
        // Number-collision P2002 rolled the whole attempt (claim included)
        // back. A committed message-id row is a real duplicate, not a
        // retryable allocator race.
        const existingMessage = await prisma.supportCaseMessage.findUnique({
          where: { messageId: payload.messageId },
          select: { id: true },
        });
        if (existingMessage) {
          return {
            ok: false,
            error: 'Duplicate message already stored as a case',
          };
        }
        if (attempt < maxAttempts - 1) continue;
        return { ok: false, error: 'failed to allocate support case number' };
      }
      throw err;
    }
  }
  return { ok: false, error: 'failed to allocate support case number' };
}

/** Demo-mode access filter — same boundary as /organizer/events. */
export function sponsorsInboxEventAccessWhere(
  demoOnly: boolean,
): Prisma.EventWhereInput | undefined {
  return demoOnly ? { AND: [publicEventListingWhere(), { demoMode: true }] } : undefined;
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
