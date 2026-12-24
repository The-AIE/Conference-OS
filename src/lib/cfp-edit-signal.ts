/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import type { CfpScore, Prisma } from '@prisma/client';
import { CFP_SPEAKER_EDIT } from '@/lib/cfp-submission-edit';
import { prisma } from '@/lib/db';

export type CfpEditSignal = {
  at: string;
  afterScore: boolean;
};

type ReviewRow = { id: string; scores: Pick<CfpScore, 'createdAt'>[] };

/**
 * Read the proposal, viewer's score and latest edit from a single snapshot.
 * AuditLog has no event column. Only inspect proposal IDs from the caller's
 * authorized queue. Each queue selects the current viewer's score only.
 */
export function withSpeakerEdits<T extends ReviewRow>(
  load: (tx: Prisma.TransactionClient) => Promise<T[]>,
) {
  return prisma.$transaction(async (tx) => {
    const submissions = await load(tx);
    const edits = await tx.auditLog.groupBy({
      by: ['entityId'],
      where: {
        action: CFP_SPEAKER_EDIT,
        entityType: 'cfp_submission',
        entityId: { in: submissions.map(s => s.id) },
      },
      _max: { createdAt: true },
    });
    const latest = new Map(edits.map(edit => [edit.entityId, edit._max.createdAt]));
    return submissions.map(submission => {
      const at = latest.get(submission.id);
      const score = submission.scores[0];
      const speakerEdit: CfpEditSignal | null = at ? {
        at: at.toISOString(),
        afterScore: !!score && at > score.createdAt,
      } : null;
      return { ...submission, speakerEdit };
    });
  }, { isolationLevel: 'RepeatableRead' });
}

/** Score timestamps are only needed on the server to derive the flag. */
export function serializeReviewScore(score: Pick<CfpScore,
  'id' | 'relevance' | 'clarity' | 'speakerCred' | 'overall' | 'notes'
>) {
  const { id, relevance, clarity, speakerCred, overall, notes } = score;
  return { id, relevance, clarity, speakerCred, overall, notes: notes ?? undefined };
}
