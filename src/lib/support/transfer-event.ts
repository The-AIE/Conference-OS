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

export async function transferSupportCaseToEvent(input: {
  caseId: string;
  destinationEventId: string;
  actorId: string;
  reason?: string | null;
}): Promise<TransferEventResult> {
  const source = await prisma.supportCase.findUnique({
    where: { id: input.caseId },
    select: {
      id: true,
      eventId: true,
      queueId: true,
      number: true,
      event: { select: { id: true, slug: true } },
    },
  });
  if (!source) return { ok: false, error: 'Case not found' };

  const destination = await prisma.event.findUnique({
    where: { id: input.destinationEventId },
    select: { id: true, slug: true },
  });
  if (!destination) return { ok: false, error: 'Destination event not found' };
  if (!source.event) return { ok: false, error: 'Source event not found' };
  if (destination.id === source.eventId) {
    return { ok: false, error: 'Case is already on that event' };
  }

  const destinationQueueId = await getSponsorsQueueId(
    destination.id,
    destination.slug,
  );
  if (!destinationQueueId) {
    return { ok: false, error: 'Destination Sponsors queue not found' };
  }

  const reason = (input.reason ?? '').trim().slice(0, 500) || 'Organizer transfer';

  const maxAttempts = 5;
  try {
    const transferred = await prisma.$transaction(async (tx) => {
      let destinationNumber = 0;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        destinationNumber = await nextCaseNumber(destination.id, tx);
        try {
          await tx.supportCase.update({
            where: { id: source.id },
            data: {
              eventId: destination.id,
              queueId: destinationQueueId,
              number: destinationNumber,
              ...optionalSubjectKindWriteFields(null),
              subjectId: null,
            },
          });
          break;
        } catch (err) {
          if (isPrismaUniqueConflict(err) && attempt < maxAttempts - 1) {
            continue;
          }
          throw err;
        }
      }
      if (!destinationNumber) {
        throw new Error('failed to allocate support case number');
      }

      const diff: SupportCaseTransferDiff = {
        sourceEventId: source.eventId,
        sourceQueueId: source.queueId,
        sourceNumber: source.number,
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
          entityId: source.id,
          diff,
        },
      });

      return { destinationNumber };
    });

    return {
      ok: true,
      caseId: source.id,
      sourceEventSlug: source.event.slug,
      destinationEventSlug: destination.slug,
      destinationNumber: transferred.destinationNumber,
    };
  } catch (err) {
    if (err instanceof Error && err.message === 'failed to allocate support case number') {
      return { ok: false, error: err.message };
    }
    throw err;
  }
}
