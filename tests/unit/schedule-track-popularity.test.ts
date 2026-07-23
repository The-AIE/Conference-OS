/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn()
}));

vi.mock('@/lib/db', () => ({
  prisma: { $queryRaw: mocks.queryRaw }
}));

import {
  loadScheduleTrackPopularity,
  TRACK_POPULARITY_LOOKBACK_DAYS
} from '@/lib/schedule-track-popularity';

describe('schedule track popularity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads event-scoped distinct visitors aggregated across current and historical slugs', async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        trackId: 'track-b',
        uniqueVisitors: BigInt(12)
      },
      {
        trackId: 'track-a',
        uniqueVisitors: BigInt(99)
      },
      {
        trackId: 'track-unknown',
        uniqueVisitors: BigInt(777)
      }
    ]);
    const now = new Date('2027-04-08T12:00:00.000Z');

    const result = await loadScheduleTrackPopularity({
      eventId: 'event-one',
      trackIds: ['track-b', 'track-a', 'track-b'],
      now
    });

    expect(result).toEqual({
      available: true,
      lookbackDays: TRACK_POPULARITY_LOOKBACK_DAYS,
      uniqueVisitorsByTrackId: { 'track-a': 99, 'track-b': 12 }
    });
    const query = mocks.queryRaw.mock.calls[0][0] as {
      strings: string[];
      values: unknown[];
    };
    expect(query.values).toEqual([
      'track-a',
      '/tracks/track-a',
      'track-b',
      '/tracks/track-b',
      'event-one',
      new Date('2027-01-08T12:00:00.000Z'),
      '/events/%'
    ]);
    expect(query.strings.join('')).toContain('COUNT(DISTINCT pv."visitorId")');
    expect(query.strings.join('')).toContain('GROUP BY tp."trackId"');
  });

  it('fails soft when analytics cannot be loaded', async () => {
    mocks.queryRaw.mockRejectedValue(new Error('database unavailable'));
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await loadScheduleTrackPopularity({
      eventId: 'event-one',
      trackIds: ['track-a']
    });

    expect(result).toEqual({
      available: false,
      lookbackDays: TRACK_POPULARITY_LOOKBACK_DAYS,
      uniqueVisitorsByTrackId: { 'track-a': 0 }
    });
    expect(warning).toHaveBeenCalledWith(
      'Schedule track popularity is unavailable; continuing without it.'
    );
    warning.mockRestore();
  });

  it('does not query analytics when the event has no tracks', async () => {
    await expect(
      loadScheduleTrackPopularity({
        eventId: 'event-one',
        trackIds: []
      })
    ).resolves.toEqual({
      available: true,
      lookbackDays: TRACK_POPULARITY_LOOKBACK_DAYS,
      uniqueVisitorsByTrackId: {}
    });
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });
});
