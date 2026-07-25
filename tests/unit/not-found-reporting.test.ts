/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  aggregateNotFoundHits,
  detectNotFoundSpikes,
  hourBucketIso,
  normalizeNotFoundPath,
  shouldSampleNotFoundHit,
} from '@/lib/not-found-reporting-core';

describe('not-found sampling + aggregation (#15)', () => {
  it('normalizes paths for stable keys', () => {
    expect(normalizeNotFoundPath('events/foo?x=1')).toBe('/events/foo');
    expect(normalizeNotFoundPath('/events/foo/')).toBe('/events/foo');
    expect(normalizeNotFoundPath('//events//foo')).toBe('/events/foo');
  });

  it('always samples external referrer hits', () => {
    const hour = hourBucketIso(new Date('2026-07-25T12:00:00.000Z'));
    expect(
      shouldSampleNotFoundHit(
        '/missing',
        'https://newsletter.example/campaign',
        hour,
        { selfHosts: new Set(['localhost:3000']) }
      )
    ).toBe(true);
  });

  it('is deterministic for same path+hour without external referrer', () => {
    const hour = '2026-07-25T12:00:00.000Z';
    const a = shouldSampleNotFoundHit('/a', null, hour);
    const b = shouldSampleNotFoundHit('/a', null, hour);
    expect(a).toBe(b);
  });

  it('aggregates top paths with referrer breakdown', () => {
    const rows = [
      {
        id: '1',
        createdAt: new Date('2026-07-25T10:00:00Z'),
        payload: {
          path: '/gone',
          referrer: 'https://t.co/x',
          referrerHost: 't.co',
        },
      },
      {
        id: '2',
        createdAt: new Date('2026-07-25T10:05:00Z'),
        payload: {
          path: '/gone',
          referrer: 'https://t.co/y',
          referrerHost: 't.co',
        },
      },
      {
        id: '3',
        createdAt: new Date('2026-07-25T10:06:00Z'),
        payload: { path: '/other', referrer: null, referrerHost: null },
      },
    ];
    const top = aggregateNotFoundHits(rows, { limit: 10 });
    expect(top[0].path).toBe('/gone');
    expect(top[0].count).toBe(2);
    expect(top[0].referrers[0]).toEqual({ referrer: 't.co', count: 2 });
  });

  it('detects spikes above threshold', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      id: String(i),
      createdAt: new Date(),
      payload: { path: '/blast-link', referrer: null, referrerHost: null },
    }));
    const spikes = detectNotFoundSpikes(rows, { threshold: 15 });
    expect(spikes).toEqual([
      expect.objectContaining({ path: '/blast-link', count: 20, threshold: 15 }),
    ]);
    expect(detectNotFoundSpikes(rows, { threshold: 50 })).toEqual([]);
  });
});
