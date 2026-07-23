/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for whole-conference EventReview aggregates, validation,
 * one-review-per-user upsert planning, and public projection filters.
 * Distinct from SessionReview (per-talk) and EventTestimonial (curated marketing).
 */

import { normalizeSafeText } from '@/lib/input-security';
import {
  MODERATION_REJECTION_MESSAGE,
  detectDisallowedContent,
} from '@/lib/moderation';

export type EventReviewStatusValue = 'PENDING' | 'APPROVED' | 'REJECTED';

export type NpsBucket = 'promoter' | 'passive' | 'detractor';

export type NpsSummary = {
  /** Count of scores that contributed (non-null 0–10). */
  total: number;
  promoters: number;
  passives: number;
  detractors: number;
  /** Percentage 0–100 of total (0 when total is 0). */
  promoterPct: number;
  passivePct: number;
  detractorPct: number;
  /**
   * Net Promoter Score = %promoters − %detractors.
   * null when there are no npsScore values.
   * Range −100…100.
   */
  nps: number | null;
};

export type EventReviewInput = {
  rating: number;
  npsScore?: number | null;
  comment?: string | null;
  attendeeName?: string | null;
};

export type ValidatedEventReviewInput = {
  rating: number;
  npsScore: number | null;
  comment: string | null;
  attendeeName: string | null;
};

export type EventReviewUpsertPlan =
  | { action: 'create' }
  | { action: 'update'; id: string };

const COMMENT_MAX = 2000;
const NAME_MAX = 120;

/** Classify a single NPS score (0–10). null if out of range. */
export function classifyNps(score: number): NpsBucket | null {
  if (!Number.isInteger(score) || score < 0 || score > 10) return null;
  if (score >= 9) return 'promoter';
  if (score >= 7) return 'passive';
  return 'detractor';
}

function pct(part: number, total: number): number {
  if (total <= 0) return 0;
  // One decimal place keeps UI readable without floating noise.
  return Math.round((part / total) * 1000) / 10;
}

/**
 * Aggregate NPS from a list of optional npsScores.
 * Ignores null/undefined and out-of-range values.
 */
export function computeNpsSummary(
  scores: Array<number | null | undefined>
): NpsSummary {
  let promoters = 0;
  let passives = 0;
  let detractors = 0;

  for (const raw of scores) {
    if (raw == null) continue;
    const bucket = classifyNps(raw);
    if (bucket === 'promoter') promoters += 1;
    else if (bucket === 'passive') passives += 1;
    else if (bucket === 'detractor') detractors += 1;
  }

  const total = promoters + passives + detractors;
  const promoterPct = pct(promoters, total);
  const passivePct = pct(passives, total);
  const detractorPct = pct(detractors, total);
  const nps =
    total === 0
      ? null
      : Math.round((promoterPct - detractorPct) * 10) / 10;

  return {
    total,
    promoters,
    passives,
    detractors,
    promoterPct,
    passivePct,
    detractorPct,
    nps,
  };
}

/** Average overall rating (1–5) from a list of ratings. null if empty. */
export function averageOverallRating(
  ratings: Array<number | null | undefined>
): number | null {
  const valid = ratings.filter(
    (r): r is number =>
      typeof r === 'number' &&
      Number.isFinite(r) &&
      r >= 1 &&
      r <= 5
  );
  if (valid.length === 0) return null;
  const sum = valid.reduce((acc, r) => acc + r, 0);
  return Math.round((sum / valid.length) * 10) / 10;
}

/**
 * Public projection: APPROVED only. Optionally require isHighlighted.
 * Never surfaces PENDING or REJECTED (hidden) rows.
 */
export function filterApprovedEventReviews<
  T extends { status: EventReviewStatusValue | string; isHighlighted: boolean },
>(
  items: T[],
  options: { highlightedOnly?: boolean } = {}
): T[] {
  return items.filter((item) => {
    if (item.status !== 'APPROVED') return false;
    if (options.highlightedOnly && !item.isHighlighted) return false;
    return true;
  });
}

/**
 * Prefer highlighted, then higher rating, then newest createdAt, then id.
 */
export function sortEventReviewsForDisplay<
  T extends {
    isHighlighted: boolean;
    rating: number;
    createdAt?: Date | string;
    id: string;
  },
>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.isHighlighted !== b.isHighlighted) {
      return a.isHighlighted ? -1 : 1;
    }
    if (a.rating !== b.rating) return b.rating - a.rating;
    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (aTime !== bTime) return bTime - aTime;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Public social-proof slice: APPROVED (+ optional highlight filter),
 * sorted for display, limited.
 */
export function selectPublicEventReviews<
  T extends {
    status: EventReviewStatusValue | string;
    isHighlighted: boolean;
    rating: number;
    createdAt?: Date | string;
    id: string;
  },
>(
  items: T[],
  options: { highlightedOnly?: boolean; limit?: number } = {}
): T[] {
  const { highlightedOnly = false, limit = 6 } = options;
  const approved = filterApprovedEventReviews(items, { highlightedOnly });
  return sortEventReviewsForDisplay(approved).slice(0, limit);
}

/**
 * Validate public submit payload. rating required 1–5; npsScore optional 0–10.
 */
export function validateEventReviewInput(
  input: EventReviewInput
):
  | { ok: true; value: ValidatedEventReviewInput }
  | { ok: false; error: string } {
  const rating = Math.round(Number(input.rating));
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return { ok: false, error: 'Overall rating must be between 1 and 5' };
  }

  let npsScore: number | null = null;
  if (input.npsScore != null && input.npsScore !== ('' as unknown as number)) {
    const nps = Math.round(Number(input.npsScore));
    if (!Number.isInteger(nps) || nps < 0 || nps > 10) {
      return {
        ok: false,
        error: 'Recommendation score must be between 0 and 10',
      };
    }
    npsScore = nps;
  }

  // Sanitize free-text comment (length + control chars). No injection check:
  // reviews are stored, not fed into an LLM. Public UGC: run moderation gate.
  const commentRaw =
    typeof input.comment === 'string' ? normalizeSafeText(input.comment) : '';
  if (commentRaw.length > COMMENT_MAX) {
    return {
      ok: false,
      error: `Comment must be ${COMMENT_MAX.toLocaleString()} characters or fewer`,
    };
  }
  if (commentRaw && detectDisallowedContent(commentRaw).flagged) {
    return { ok: false, error: MODERATION_REJECTION_MESSAGE };
  }
  const comment = commentRaw ? commentRaw : null;

  const nameRaw =
    typeof input.attendeeName === 'string'
      ? normalizeSafeText(input.attendeeName)
      : '';
  if (nameRaw.length > NAME_MAX) {
    return {
      ok: false,
      error: `Name must be ${NAME_MAX.toLocaleString()} characters or fewer`,
    };
  }
  if (nameRaw && detectDisallowedContent(nameRaw).flagged) {
    return { ok: false, error: MODERATION_REJECTION_MESSAGE };
  }
  const attendeeName = nameRaw ? nameRaw : null;

  return {
    ok: true,
    value: { rating, npsScore, comment, attendeeName },
  };
}

/**
 * One conference review per signed-in attendee: if a row already exists for
 * this clerkUserId + event, plan an update; otherwise create.
 */
export function planEventReviewUpsert(
  existing: { id: string } | null | undefined
): EventReviewUpsertPlan {
  if (existing?.id) {
    return { action: 'update', id: existing.id };
  }
  return { action: 'create' };
}

/** Aggregate header for organizer + public surfaces. */
export function summarizeEventReviews(
  reviews: Array<{
    rating: number;
    npsScore?: number | null;
    status?: EventReviewStatusValue | string;
  }>,
  options: { approvedOnly?: boolean } = {}
): {
  count: number;
  averageRating: number | null;
  nps: NpsSummary;
} {
  const rows = options.approvedOnly
    ? reviews.filter((r) => r.status === 'APPROVED')
    : reviews;

  return {
    count: rows.length,
    averageRating: averageOverallRating(rows.map((r) => r.rating)),
    nps: computeNpsSummary(rows.map((r) => r.npsScore ?? null)),
  };
}

/** Card shape for public event-home conference reviews. */
export type PublicEventReviewCard = {
  id: string;
  rating: number;
  comment: string | null;
  attendeeName: string | null;
  isHighlighted: boolean;
  npsScore: number | null;
  createdAt: Date;
};
