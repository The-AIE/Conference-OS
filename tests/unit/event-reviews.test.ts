/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  averageOverallRating,
  classifyNps,
  computeNpsSummary,
  filterApprovedEventReviews,
  planEventReviewUpsert,
  selectPublicEventReviews,
  summarizeEventReviews,
  validateEventReviewInput,
} from '../../src/lib/event-reviews';

describe('classifyNps / computeNpsSummary', () => {
  it('classifies promoters (9–10), passives (7–8), detractors (0–6)', () => {
    expect(classifyNps(10)).toBe('promoter');
    expect(classifyNps(9)).toBe('promoter');
    expect(classifyNps(8)).toBe('passive');
    expect(classifyNps(7)).toBe('passive');
    expect(classifyNps(6)).toBe('detractor');
    expect(classifyNps(0)).toBe('detractor');
    expect(classifyNps(11)).toBeNull();
    expect(classifyNps(-1)).toBeNull();
  });

  it('computes % promoters / passives / detractors and NPS = %prom − %detr', () => {
    // 2 promoters, 1 passive, 1 detractor → 50% / 25% / 25% → NPS 25
    const summary = computeNpsSummary([10, 9, 7, 3]);
    expect(summary.total).toBe(4);
    expect(summary.promoters).toBe(2);
    expect(summary.passives).toBe(1);
    expect(summary.detractors).toBe(1);
    expect(summary.promoterPct).toBe(50);
    expect(summary.passivePct).toBe(25);
    expect(summary.detractorPct).toBe(25);
    expect(summary.nps).toBe(25);
  });

  it('ignores null / out-of-range scores and returns null NPS when empty', () => {
    expect(computeNpsSummary([null, undefined, 12, -2])).toEqual({
      total: 0,
      promoters: 0,
      passives: 0,
      detractors: 0,
      promoterPct: 0,
      passivePct: 0,
      detractorPct: 0,
      nps: null,
    });
    // All promoters → NPS 100
    expect(computeNpsSummary([10, 9, 10]).nps).toBe(100);
    // All detractors → NPS -100
    expect(computeNpsSummary([0, 1, 6]).nps).toBe(-100);
  });
});

describe('one-review-per-user upsert plan', () => {
  it('plans create when no existing row', () => {
    expect(planEventReviewUpsert(null)).toEqual({ action: 'create' });
    expect(planEventReviewUpsert(undefined)).toEqual({ action: 'create' });
  });

  it('plans update when a row already exists for the attendee', () => {
    expect(planEventReviewUpsert({ id: 'rev_abc' })).toEqual({
      action: 'update',
      id: 'rev_abc',
    });
  });

  it('validateEventReviewInput enforces rating 1–5 and nps 0–10', () => {
    expect(validateEventReviewInput({ rating: 0 }).ok).toBe(false);
    expect(validateEventReviewInput({ rating: 6 }).ok).toBe(false);
    expect(
      validateEventReviewInput({ rating: 5, npsScore: 11 }).ok
    ).toBe(false);
    expect(
      validateEventReviewInput({ rating: 5, npsScore: -1 }).ok
    ).toBe(false);

    const ok = validateEventReviewInput({
      rating: 4,
      npsScore: 9,
      comment: '  Great event  ',
      attendeeName: ' Ada ',
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value).toEqual({
        rating: 4,
        npsScore: 9,
        comment: 'Great event',
        attendeeName: 'Ada',
      });
    }

    const optionalNps = validateEventReviewInput({ rating: 3 });
    expect(optionalNps.ok).toBe(true);
    if (optionalNps.ok) {
      expect(optionalNps.value.npsScore).toBeNull();
    }
  });
});

describe('public projection — APPROVED only', () => {
  function row(
    overrides: Partial<{
      id: string;
      status: string;
      isHighlighted: boolean;
      rating: number;
      createdAt: string;
    }> = {}
  ) {
    return {
      id: overrides.id ?? 'r1',
      status: overrides.status ?? 'APPROVED',
      isHighlighted: overrides.isHighlighted ?? false,
      rating: overrides.rating ?? 5,
      createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
    };
  }

  it('filterApprovedEventReviews drops PENDING and REJECTED', () => {
    const items = [
      row({ id: 'a', status: 'APPROVED', isHighlighted: true }),
      row({ id: 'b', status: 'PENDING', isHighlighted: true }),
      row({ id: 'c', status: 'REJECTED' }),
      row({ id: 'd', status: 'APPROVED', isHighlighted: false }),
    ];
    expect(filterApprovedEventReviews(items).map((r) => r.id)).toEqual([
      'a',
      'd',
    ]);
    expect(
      filterApprovedEventReviews(items, { highlightedOnly: true }).map(
        (r) => r.id
      )
    ).toEqual(['a']);
  });

  it('selectPublicEventReviews never surfaces PENDING/REJECTED', () => {
    const items = [
      row({ id: 'pending', status: 'PENDING', rating: 5, isHighlighted: true }),
      row({ id: 'rejected', status: 'REJECTED', rating: 5, isHighlighted: true }),
      row({ id: 'ok-hi', status: 'APPROVED', rating: 4, isHighlighted: true }),
      row({ id: 'ok-lo', status: 'APPROVED', rating: 5, isHighlighted: false }),
    ];
    const selected = selectPublicEventReviews(items, { limit: 10 });
    expect(selected.map((r) => r.id)).toEqual(['ok-hi', 'ok-lo']);
    expect(selected.every((r) => r.status === 'APPROVED')).toBe(true);

    const highlighted = selectPublicEventReviews(items, {
      highlightedOnly: true,
      limit: 10,
    });
    expect(highlighted.map((r) => r.id)).toEqual(['ok-hi']);
  });

  it('summarizeEventReviews can restrict to APPROVED for public aggregates', () => {
    const reviews = [
      { rating: 5, npsScore: 10, status: 'APPROVED' as const },
      { rating: 1, npsScore: 0, status: 'PENDING' as const },
      { rating: 4, npsScore: 8, status: 'APPROVED' as const },
    ];
    const all = summarizeEventReviews(reviews);
    expect(all.count).toBe(3);
    expect(all.averageRating).toBe(3.3);

    const publicAgg = summarizeEventReviews(reviews, { approvedOnly: true });
    expect(publicAgg.count).toBe(2);
    expect(publicAgg.averageRating).toBe(4.5);
    expect(publicAgg.nps.total).toBe(2);
    // 1 promoter (10), 1 passive (8) → 50% − 0% = 50
    expect(publicAgg.nps.nps).toBe(50);
  });

  it('averageOverallRating returns null for empty input', () => {
    expect(averageOverallRating([])).toBeNull();
    expect(averageOverallRating([null, undefined])).toBeNull();
  });
});
