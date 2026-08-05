/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { selectFeaturedSession } from '@/lib/featured-session';

const session = (
  id: string,
  overrides: Partial<{
    isFeatured: boolean;
    featuredOrder: number | null;
    sessionType: string;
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
