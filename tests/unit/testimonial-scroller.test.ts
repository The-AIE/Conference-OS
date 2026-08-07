/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { filterHighlightedTestimonials } from '@/components/testimonial-scroller';
import type { TestimonialCard } from '@/lib/testimonials';

const card = (
  id: string,
  overrides: Partial<TestimonialCard> = {}
): TestimonialCard => ({
  id,
  eventId: 'evt-1',
  authorName: `Author ${id}`,
  authorRole: 'Attendee',
  authorTitle: 'Engineer',
  avatarUrl: null,
  quote: `Quote from ${id}`,
  rating: 5,
  mediaUrl: null,
  mediaType: null,
  isHighlighted: true,
  ...overrides,
});

describe('filterHighlightedTestimonials', () => {
  it('keeps only isHighlighted rows', () => {
    const items = [
      card('a', { isHighlighted: true }),
      card('b', { isHighlighted: false }),
      card('c', { isHighlighted: true }),
    ];
    expect(filterHighlightedTestimonials(items).map((t) => t.id)).toEqual([
      'a',
      'c',
    ]);
  });

  it('returns empty when nothing is highlighted', () => {
    expect(
      filterHighlightedTestimonials([
        card('x', { isHighlighted: false }),
        card('y', { isHighlighted: false }),
      ])
    ).toEqual([]);
  });

  it('preserves order of highlighted cards', () => {
    const items = [
      card('first', { isHighlighted: true, rating: 3 }),
      card('skip', { isHighlighted: false }),
      card('second', { isHighlighted: true, rating: 5 }),
    ];
    expect(filterHighlightedTestimonials(items).map((t) => t.id)).toEqual([
      'first',
      'second',
    ]);
  });

  it('passes through media fields for scroller cards', () => {
    const withMedia = card('clip', {
      isHighlighted: true,
      mediaUrl: 'https://cdn.example.com/clip.mp4',
      mediaType: 'video',
    });
    const [result] = filterHighlightedTestimonials([withMedia]);
    expect(result.mediaUrl).toBe('https://cdn.example.com/clip.mp4');
    expect(result.mediaType).toBe('video');
    expect(result.quote).toBe('Quote from clip');
    expect(result.authorName).toBe('Author clip');
    expect(result.rating).toBe(5);
  });
});
