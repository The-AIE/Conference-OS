/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { session: { findMany: mocks.findMany } },
}));

import { getPublishedTrackSessions } from '@/lib/public-event-contract';

describe('public track session contract gates', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns no sessions while the event schedule is draft', async () => {
    await expect(
      getPublishedTrackSessions({
        eventId: 'event-1',
        trackId: 'track-1',
        scheduleStatus: 'DRAFT',
      })
    ).resolves.toEqual([]);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it('queries only published sessions for a published schedule', async () => {
    mocks.findMany.mockResolvedValue([]);

    await getPublishedTrackSessions({
      eventId: 'event-1',
      trackId: 'track-1',
      scheduleStatus: 'PUBLISHED',
    });

    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventId: 'event-1',
          trackId: 'track-1',
          isPublished: true,
        },
        orderBy: [{ featuredOrder: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
      })
    );
  });
});
