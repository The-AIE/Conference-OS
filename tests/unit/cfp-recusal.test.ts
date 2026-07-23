/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  activeRecusals,
  findActiveRecusalForReviewer,
  isActiveRecusal,
  scoresExcludingRecusedReviewers,
} from '../../src/lib/cfp-recusal';

describe('isActiveRecusal', () => {
  it('is false for null/undefined', () => {
    expect(isActiveRecusal(null)).toBe(false);
    expect(isActiveRecusal(undefined)).toBe(false);
  });

  it('is true when clearedAt is null', () => {
    expect(
      isActiveRecusal({ reviewerClerkId: 'u1', clearedAt: null })
    ).toBe(true);
  });

  it('is false when clearedAt is set', () => {
    expect(
      isActiveRecusal({
        reviewerClerkId: 'u1',
        clearedAt: new Date('2026-07-01'),
      })
    ).toBe(false);
  });
});

describe('findActiveRecusalForReviewer', () => {
  const rows = [
    { reviewerClerkId: 'u1', clearedAt: null, reason: 'Co-author' },
    {
      reviewerClerkId: 'u2',
      clearedAt: new Date('2026-06-01'),
      reason: 'Cleared',
    },
  ];

  it('finds active recusal for the reviewer', () => {
    expect(findActiveRecusalForReviewer(rows, 'u1')?.reason).toBe('Co-author');
  });

  it('ignores cleared recusals', () => {
    expect(findActiveRecusalForReviewer(rows, 'u2')).toBeUndefined();
  });

  it('returns undefined when no match', () => {
    expect(findActiveRecusalForReviewer(rows, 'u9')).toBeUndefined();
  });
});

describe('scoresExcludingRecusedReviewers', () => {
  const scores = [
    { id: 's1', reviewerClerkId: 'u1', overall: 5 },
    { id: 's2', reviewerClerkId: 'u2', overall: 3 },
    { id: 's3', reviewerClerkId: 'u3', overall: 4 },
  ];

  it('returns all scores when no recusals', () => {
    expect(scoresExcludingRecusedReviewers(scores, [])).toHaveLength(3);
    expect(scoresExcludingRecusedReviewers(scores, undefined)).toHaveLength(3);
  });

  it('omits scores from actively recused reviewers', () => {
    const filtered = scoresExcludingRecusedReviewers(scores, [
      { reviewerClerkId: 'u2', clearedAt: null },
      {
        reviewerClerkId: 'u3',
        clearedAt: new Date('2026-01-01'),
      },
    ]);
    expect(filtered.map((s) => s.id)).toEqual(['s1', 's3']);
  });

  it('does not drop scores without reviewerClerkId', () => {
    const mixed = [
      { id: 'a', overall: 4 },
      { id: 'b', reviewerClerkId: 'u1', overall: 2 },
    ];
    const filtered = scoresExcludingRecusedReviewers(mixed, [
      { reviewerClerkId: 'u1', clearedAt: null },
    ]);
    expect(filtered.map((s) => s.id)).toEqual(['a']);
  });
});

describe('activeRecusals', () => {
  it('filters to uncleared rows only', () => {
    const active = activeRecusals([
      { reviewerClerkId: 'u1', clearedAt: null },
      { reviewerClerkId: 'u2', clearedAt: new Date() },
    ]);
    expect(active).toHaveLength(1);
    expect(active[0].reviewerClerkId).toBe('u1');
  });
});
