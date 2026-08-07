/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  resolveHighlightVideoUrl,
  selectFeaturedSession,
  selectFeaturedSessions,
} from '@/lib/featured-session';

const session = (
  id: string,
  overrides: Partial<{
    isFeatured: boolean;
    featuredOrder: number | null;
    sessionType: string;
    startTime: Date;
    highlightVideoUrl: string | null;
    recordingUrl: string | null;
  }> = {}
) => ({
  id,
  isFeatured: false,
  featuredOrder: null,
  sessionType: 'TALK',
  startTime: new Date(`2026-09-${id === 'one' ? '01' : '02'}T10:00:00Z`),
  ...overrides,
});

describe('selectFeaturedSession', () => {
  it('prefers the curated order over session type', () => {
    const keynote = session('one', { sessionType: 'KEYNOTE' });
    const curated = session('two', { isFeatured: true, featuredOrder: 0 });

    expect(selectFeaturedSession([keynote, curated])).toBe(curated);
  });

  it('keeps the existing heuristic when no session is curated', () => {
    const keynote = session('one', { sessionType: 'KEYNOTE' });
    const talk = session('two');

    expect(selectFeaturedSession([talk, keynote])).toBe(keynote);
  });
});

describe('selectFeaturedSessions (#917 keynotes grid)', () => {
  it('returns only isFeatured sessions ordered by featuredOrder then startTime', () => {
    const late = session('late', {
      isFeatured: true,
      featuredOrder: 2,
      startTime: new Date('2026-09-03T10:00:00Z'),
    });
    const first = session('first', {
      isFeatured: true,
      featuredOrder: 0,
      startTime: new Date('2026-09-02T10:00:00Z'),
    });
    const middle = session('middle', {
      isFeatured: true,
      featuredOrder: 1,
      startTime: new Date('2026-09-01T10:00:00Z'),
    });
    const ignored = session('ignore', {
      isFeatured: false,
      sessionType: 'KEYNOTE',
    });

    expect(selectFeaturedSessions([late, first, middle, ignored]).map((s) => s.id)).toEqual([
      'first',
      'middle',
      'late',
    ]);
  });

  it('puts null featuredOrder at the end, then sorts by startTime', () => {
    const withOrder = session('ordered', {
      isFeatured: true,
      featuredOrder: 0,
    });
    const nullOrderLater = session('null-b', {
      isFeatured: true,
      featuredOrder: null,
      startTime: new Date('2026-09-05T10:00:00Z'),
    });
    const nullOrderEarlier = session('null-a', {
      isFeatured: true,
      featuredOrder: null,
      startTime: new Date('2026-09-04T10:00:00Z'),
    });

    expect(
      selectFeaturedSessions([nullOrderLater, withOrder, nullOrderEarlier]).map(
        (s) => s.id
      )
    ).toEqual(['ordered', 'null-a', 'null-b']);
  });

  it('returns empty when no session is featured', () => {
    expect(selectFeaturedSessions([session('a'), session('b')])).toEqual([]);
  });
});

describe('resolveHighlightVideoUrl', () => {
  it('prefers highlightVideoUrl over recordingUrl', () => {
    expect(
      resolveHighlightVideoUrl({
        highlightVideoUrl: 'https://cdn.example.com/highlight.mp4',
        recordingUrl: 'https://cdn.example.com/full.mp4',
      })
    ).toBe('https://cdn.example.com/highlight.mp4');
  });

  it('falls back to recordingUrl when highlight is blank/null', () => {
    expect(
      resolveHighlightVideoUrl({
        highlightVideoUrl: '  ',
        recordingUrl: 'https://cdn.example.com/full.mp4',
      })
    ).toBe('https://cdn.example.com/full.mp4');
    expect(
      resolveHighlightVideoUrl({
        highlightVideoUrl: null,
        recordingUrl: 'https://cdn.example.com/full.mp4',
      })
    ).toBe('https://cdn.example.com/full.mp4');
  });

  it('returns null when neither URL is set (placeholder state)', () => {
    expect(
      resolveHighlightVideoUrl({
        highlightVideoUrl: null,
        recordingUrl: null,
      })
    ).toBeNull();
  });
});
