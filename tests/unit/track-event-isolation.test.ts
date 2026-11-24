/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  trackFindFirst: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    track: { findFirst: mocks.trackFindFirst },
  },
}));

vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));

import { ScheduleComingSoon } from '@/components/schedule-coming-soon';
import TrackPage from '../../src/app/(public)/events/[eventSlug]/tracks/[trackId]/page';

const params = Promise.resolve({ eventSlug: 'event-a', trackId: 'track-b' });

const event = {
  id: 'event-a-id',
  name: 'Event A',
  slug: 'event-a',
  status: 'COMING_SOON',
  scheduleStatus: 'PUBLISHED',
  startDate: new Date('2026-08-01T13:00:00.000Z'),
  endDate: new Date('2026-08-01T21:00:00.000Z'),
  timezone: 'America/New_York',
};

describe('public track page isolation and publication gate', () => {
  beforeEach(() => vi.clearAllMocks());

  it('binds the requested track to the event resolved from the URL', async () => {
    mocks.eventFindUnique.mockResolvedValue(event);
    mocks.trackFindFirst.mockResolvedValue(null);

    await expect(TrackPage({ params })).rejects.toThrow('NEXT_NOT_FOUND');

    expect(mocks.trackFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'track-b', eventId: 'event-a-id' },
        select: { id: true, name: true, description: true, color: true },
      })
    );
    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ status: true, scheduleStatus: true }),
      })
    );
    expect(mocks.notFound).toHaveBeenCalledOnce();
  });

  it('does not query or disclose a track while the event schedule is draft', async () => {
    mocks.eventFindUnique.mockResolvedValue({ ...event, scheduleStatus: 'DRAFT' });

    const result = (await TrackPage({ params })) as ReactElement<{
      eventName: string;
      eventSlug: string;
      status: string;
    }>;

    expect(result.type).toBe(ScheduleComingSoon);
    expect(result.props).toEqual({
      eventName: 'Event A',
      eventSlug: 'event-a',
      status: 'COMING_SOON',
    });
    expect(mocks.trackFindFirst).not.toHaveBeenCalled();
  });
});
