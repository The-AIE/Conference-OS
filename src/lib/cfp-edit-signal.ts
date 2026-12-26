/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import type { CfpScore, Prisma } from '@prisma/client';
import { isActiveRecusal } from '@/lib/cfp-recusal';
import { CFP_SPEAKER_EDIT } from '@/lib/cfp-submission-edit';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';

const log = createLogger('cfp-edit-signal');

// A null signal means no edits. A null timestamp means history was unavailable.
export type CfpEditSignal =
  | { at: string; afterScore: boolean }
  | { at: null; afterScore: false };

type ReviewRow = {
  id: string;
  scores: Pick<CfpScore, 'createdAt'>[];
  recusals: { clearedAt: Date | null }[];
};

/**
 * Read the proposal, viewer's score and latest edit from a single snapshot.
 * AuditLog has no event column. Only inspect proposal IDs from the caller's
 * authorized queue. Each queue selects the current viewer's score only.
 */
export async function withSpeakerEdits<T extends ReviewRow>(
  load: (tx: Prisma.TransactionClient) => Promise<T[]>,
) {
  let loaded: T[] | undefined;
  const { submissions, edits } = await prisma.$transaction(async (tx) => {
    loaded = await load(tx);
    const edits = await tx.auditLog.groupBy({
      by: ['entityId'],
      where: {
        action: CFP_SPEAKER_EDIT,
        entityType: 'cfp_submission',
        entityId: { in: loaded.map(s => s.id) },
      },
      _max: { createdAt: true },
    });
    return { submissions: loaded, edits };
  }, { isolationLevel: 'RepeatableRead' }).catch((error: unknown) => {
    // A failed audit query can abort the transaction. Only reuse a completed,
    // authorized read. Never retry without the caller's filters.
    if (!loaded) throw error;
    log.warn('Speaker edit history unavailable for CFP review');
    return { submissions: loaded, edits: null };
  });

  const latest = edits && new Map(edits.map(edit => [edit.entityId, edit._max.createdAt]));
  return submissions.map(submission => {
    let speakerEdit: CfpEditSignal | null = null;
    const at = latest?.get(submission.id);
    if (!latest) {
      speakerEdit = { at: null, afterScore: false };
    } else if (at) {
      // A score row may survive a recusal. Never infer eligibility from it.
      const score = submission.recusals.some(isActiveRecusal) ? undefined : submission.scores[0];
      speakerEdit = { at: at.toISOString(), afterScore: !!score && at > score.createdAt };
    }
    return { ...submission, speakerEdit };
  });
}

/** Score timestamps are only needed on the server to derive the flag. */
export function serializeReviewScore(score: Pick<CfpScore,
  'id' | 'relevance' | 'clarity' | 'speakerCred' | 'overall' | 'notes'
>) {
  const { id, relevance, clarity, speakerCred, overall, notes } = score;
  return { id, relevance, clarity, speakerCred, overall, notes: notes ?? undefined };
}
