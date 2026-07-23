/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for CFP conflict-of-interest (COI) self-recusal.
 * Active recusal = row with clearedAt == null.
 */

/**
 * Recusal row shape used by pure helpers. `reviewerClerkId` is required for
 * aggregate filtering / lookup helpers; `isActiveRecusal` only needs clearedAt
 * (Prisma selects may omit other columns).
 */
export type CfpRecusalLike = {
  reviewerClerkId?: string;
  clearedAt?: Date | string | null;
  reason?: string | null;
  recusedAt?: Date | string | null;
};

export type CfpScoreLike = {
  reviewerClerkId?: string | null;
  overall: number;
  relevance?: number;
  clarity?: number;
  speakerCred?: number;
};

/** True when the recusal row is currently in force. */
export function isActiveRecusal(
  recusal: CfpRecusalLike | null | undefined
): boolean {
  if (!recusal) return false;
  return recusal.clearedAt == null;
}

/** Active recusal for a specific reviewer clerk id, if any. */
export function findActiveRecusalForReviewer(
  recusals: CfpRecusalLike[] | null | undefined,
  reviewerClerkId: string
): CfpRecusalLike | undefined {
  if (!recusals?.length || !reviewerClerkId) return undefined;
  return recusals.find(
    (r) => r.reviewerClerkId === reviewerClerkId && isActiveRecusal(r)
  );
}

/**
 * Filter scores for organizer aggregates: drop any score whose reviewer has
 * an active recusal on this submission. Peer-blind scoring is unchanged —
 * this runs only on the organizer surface.
 */
export function scoresExcludingRecusedReviewers<T extends CfpScoreLike>(
  scores: T[],
  recusals: CfpRecusalLike[] | null | undefined
): T[] {
  if (!scores.length) return scores;
  if (!recusals?.length) return scores;

  const recused = new Set(
    recusals
      .filter((r) => isActiveRecusal(r) && r.reviewerClerkId)
      .map((r) => r.reviewerClerkId as string)
  );
  if (recused.size === 0) return scores;

  return scores.filter((s) => {
    if (!s.reviewerClerkId) return true;
    return !recused.has(s.reviewerClerkId);
  });
}

/** Active recusals only (for organizer visibility lists). */
export function activeRecusals(
  recusals: CfpRecusalLike[] | null | undefined
): CfpRecusalLike[] {
  if (!recusals?.length) return [];
  return recusals.filter((r) => isActiveRecusal(r));
}

/** Max length for optional COI reason free text. */
export const CFP_RECUSAL_REASON_MAX = 1000;
