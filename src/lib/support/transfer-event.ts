/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

/**
 * #1745 Cross-event SupportCase transfer.
 *
 * Atomic: eventId + queueId + destination number change together inside one
 * transaction, with retry on the destination [eventId, number] unique
 * constraint (same allocator as inbound create).
 *
 * CRM revalidation (explicit tested rules):
 *   - Clear subjectKind / subjectKindKey / subjectId. Do not auto-remap to a
 *     same-named sponsor in the destination event (silent wrong-deal risk).
 *   - Leave CrmDeliverable.eventId untouched. Deliverables stay on the source
 *     event; only caseId continues to point at the (now cross-event) case.
 *     This is a deliberate asymmetry — CrmDeliverable.eventId is required and
 *     event-scoped independently of SupportCase.eventId.
 */

import { prisma } from '@/lib/db';
import { optionalSubjectKindWriteFields } from '@/lib/crm/registry';
import {
  isPrismaUniqueConflict,
  nextCaseNumber,
} from '@/lib/support/case-number';
import { getSponsorsQueueId } from '@/lib/support/cross-event-routing';

export const SUPPORT_CASE_TRANSFER_EVENT_ACTION = 'support_case.transfer_event';

export type TransferEventResult =
  | {
      ok: true;
      caseId: string;
      sourceEventSlug: string;
      destinationEventSlug: string;
      destinationNumber: number;
    }
  | { ok: false; error: string };

export type SupportCaseTransferDiff = {
  sourceEventId: string;
  sourceQueueId: string;
  sourceNumber: number;
  destinationEventId: string;
  destinationQueueId: string;
  destinationNumber: number;
  reason: string;
};

class TransferRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransferRejectedError';
  }
}

export async function transferSupportCaseToEvent(input: {
  caseId: string;
  destinationEventId: string;
  actorId: string;
  reason?: string | null;
  /**
   * Source event/queue/number the caller observed when the organizer
   * clicked transfer — captured BEFORE this function (and its transaction)
   * opens. The compare-and-set WHERE clause uses these values, not a
   * freshly-read row, so a concurrent transfer cannot be adopted as the
   * new expected source.
   */
  expectedEventId: string;
  expectedQueueId: string;
  expectedNumber: number;
}): Promise<TransferEventResult> {
  const existing = await prisma.supportCase.findUnique({
    where: { id: input.caseId },
    select: { id: true },
  });
  if (!existing) return { ok: false, error: 'Case not found' };

  const destination = await prisma.event.findUnique({
    where: { id: input.destinationEventId },
    select: { id: true, slug: true },
  });
  if (!destination) return { ok: false, error: 'Destination event not found' };
  if (destination.id === input.expectedEventId) {
    return { ok: false, error: 'Case is already on that event' };
  }

  const sourceEvent = await prisma.event.findUnique({
    where: { id: input.expectedEventId },
    select: { slug: true },
  });
  if (!sourceEvent) return { ok: false, error: 'Source event not found' };

  const destinationQueueId = await getSponsorsQueueId(
    destination.id,
    destination.slug,
  );
  if (!destinationQueueId) {
    return { ok: false, error: 'Destination Sponsors queue not found' };
  }

  const reason = (input.reason ?? '').trim().slice(0, 500) || 'Organizer transfer';

  // Number allocation retries as SEPARATE transactions. A P2002 unique
  // violation aborts the whole Postgres transaction, so retrying nextCaseNumber
  // inside the same interactive transaction can never succeed.
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const transferred = await prisma.$transaction(async (tx) => {
        const destinationNumber = await nextCaseNumber(destination.id, tx);
        // CAS against the CALLER's originally observed source, not a value
        // this transaction just read. A fresh read would match whatever the
        // case is NOW — including a concurrent transfer that already landed
        // — and the update would succeed against the wrong source.
        const updated = await tx.supportCase.updateMany({
          where: {
            id: input.caseId,
            eventId: input.expectedEventId,
            queueId: input.expectedQueueId,
            number: input.expectedNumber,
          },
          data: {
            eventId: destination.id,
            queueId: destinationQueueId,
            number: destinationNumber,
            ...optionalSubjectKindWriteFields(null),
            subjectId: null,
          },
        });
        if (updated.count !== 1) {
          throw new TransferRejectedError(
            'Case was transferred by another request',
          );
        }

        const diff: SupportCaseTransferDiff = {
          sourceEventId: input.expectedEventId,
          sourceQueueId: input.expectedQueueId,
          sourceNumber: input.expectedNumber,
          destinationEventId: destination.id,
          destinationQueueId: destinationQueueId,
          destinationNumber,
          reason,
        };

        await tx.auditLog.create({
          data: {
            actorType: 'HUMAN',
            actorId: input.actorId,
            action: SUPPORT_CASE_TRANSFER_EVENT_ACTION,
            entityType: 'SupportCase',
            entityId: input.caseId,
            diff,
          },
        });

        return { destinationNumber };
      });

      return {
        ok: true,
        caseId: input.caseId,
        sourceEventSlug: sourceEvent.slug,
        destinationEventSlug: destination.slug,
        destinationNumber: transferred.destinationNumber,
      };
    } catch (err) {
      if (err instanceof TransferRejectedError) {
        return { ok: false, error: err.message };
      }
      if (isPrismaUniqueConflict(err) && attempt < maxAttempts - 1) {
        continue;
      }
      if (
        err instanceof Error &&
        err.message === 'failed to allocate support case number'
      ) {
        return { ok: false, error: err.message };
      }
      throw err;
    }
  }
  return { ok: false, error: 'failed to allocate support case number' };
}
