/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  filterApprovedTestimonials,
  selectCrossEventSocialProof,
  sortTestimonialsForDisplay,
} from '../../src/lib/testimonials';

function row(
  overrides: Partial<{
    id: string;
    eventId: string;
    status: string;
    isHighlighted: boolean;
    rating: number | null;
  }> = {}
) {
  return {
    id: overrides.id ?? 't1',
    eventId: overrides.eventId ?? 'e1',
    status: overrides.status ?? 'APPROVED',
    isHighlighted: overrides.isHighlighted ?? false,
    rating: overrides.rating ?? 5,
  };
}

describe('testimonials helpers', () => {
  it('filters to APPROVED only (and optional highlighted)', () => {
    const items = [
      row({ id: 'a', status: 'APPROVED', isHighlighted: true }),
      row({ id: 'b', status: 'PENDING', isHighlighted: true }),
      row({ id: 'c', status: 'REJECTED' }),
      row({ id: 'd', status: 'APPROVED', isHighlighted: false }),
    ];
    expect(filterApprovedTestimonials(items).map((t) => t.id)).toEqual([
      'a',
      'd',
    ]);
    expect(
      filterApprovedTestimonials(items, { highlightedOnly: true }).map(
        (t) => t.id
      )
    ).toEqual(['a']);
  });

  it('sorts highlighted first, then higher rating, then id', () => {
    const items = [
      row({ id: 'z', isHighlighted: false, rating: 5 }),
      row({ id: 'm', isHighlighted: true, rating: 3 }),
      row({ id: 'a', isHighlighted: true, rating: 5 }),
      row({ id: 'b', isHighlighted: true, rating: 5 }),
    ];
    expect(sortTestimonialsForDisplay(items).map((t) => t.id)).toEqual([
      'a',
      'b',
      'm',
      'z',
    ]);
  });

  it('selects cross-event highlighted social proof with exclude + limit', () => {
    const items = [
      row({ id: '1', eventId: 'current', isHighlighted: true, rating: 5 }),
      row({ id: '2', eventId: 'other', isHighlighted: true, rating: 4 }),
      row({ id: '3', eventId: 'other2', isHighlighted: true, rating: 5 }),
      row({ id: '4', eventId: 'other3', isHighlighted: false, rating: 5 }),
      row({
        id: '5',
        eventId: 'other4',
        status: 'PENDING',
        isHighlighted: true,
        rating: 5,
      }),
    ];
    const selected = selectCrossEventSocialProof(items, {
      excludeEventId: 'current',
      limit: 2,
    });
    expect(selected.map((t) => t.id)).toEqual(['3', '2']);
    expect(selected.every((t) => t.eventId !== 'current')).toBe(true);
  });
});
