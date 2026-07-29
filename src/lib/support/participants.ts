/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import { prisma } from '@/lib/db';
import {
  type ParticipantCandidate,
  collectParticipantCandidates,
  buildReplyAllRecipients,
} from '@/lib/support/participants-core';

export {
  collectParticipantCandidates,
  buildReplyAllRecipients,
  type ParticipantCandidate,
} from '@/lib/support/participants-core';

/**
 * Upsert participants for a case. Idempotent on [caseId, email].
 */
export async function upsertCaseParticipants(input: {
  caseId: string;
  candidates: ParticipantCandidate[];
}): Promise<number> {
  let n = 0;
  for (const c of input.candidates) {
    await prisma.supportCaseParticipant.upsert({
      where: {
        caseId_email: { caseId: input.caseId, email: c.email },
      },
      create: {
        caseId: input.caseId,
        email: c.email,
        name: c.name ?? null,
        source: c.source,
      },
      update: {
        ...(c.name ? { name: c.name } : {}),
      },
      select: { id: true },
    });
    n += 1;
  }
  return n;
}
