/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ eventFindUnique: vi.fn() }));

vi.mock('@/lib/db', () => ({
  prisma: { event: { findUnique: mocks.eventFindUnique } },
}));

import { ScheduleComingSoon } from '@/components/schedule-coming-soon';
import SchedulePage from '../../src/app/(public)/events/[eventSlug]/schedule/page';
import ScheduleClient from '../../src/app/(public)/events/[eventSlug]/schedule/schedule-client';

const params = Promise.resolve({ eventSlug: 'test-event' });

describe('public schedule page gate', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders the coming-soon state without serializing draft sessions', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      name: 'Test Event',
      status: 'PUBLISHED',
      scheduleStatus: 'DRAFT',
      timezone: 'America/New_York',
      tracks: [{
        id: 'secret-track', name: 'Secret', color: null,
        marketingDescription: 'Not ready to announce',
      }],
      sessions: [{ id: 'secret-session', title: 'Not public yet' }],
    });

    const result = (await SchedulePage({ params })) as ReactElement<{
      eventName: string;
      eventSlug: string;
      status: string;
    }>;

    expect(result.type).toBe(ScheduleComingSoon);
    expect(result.props).toEqual({
      eventName: 'Test Event',
      eventSlug: 'test-event',
      status: 'PUBLISHED',
    });
    // #288: the page loads the event with `include` and no top-level `select`,
    // so every scalar column, including the lifecycle `status`, is returned.
    // If this query ever narrows to a `select`, it must name `status`.
    const query = mocks.eventFindUnique.mock.calls[0][0];
    if ('select' in query) {
      expect(query.select).toMatchObject({ status: true });
    } else {
      expect(query).toHaveProperty('include');
    }
  });

  it.each([null, 'PUBLISHED'] as const)('renders the schedule for %s state', async (status) => {
    mocks.eventFindUnique.mockResolvedValue({
      name: 'Test Event',
      scheduleStatus: status,
      timezone: 'America/New_York',
      tracks: [],
      sessions: [],
    });

    const result = (await SchedulePage({ params })) as ReactElement;
    expect(result.type).toBe(ScheduleClient);
  });

  it.each([
    ['  Learn to build AI products.  ', 'Learn to build AI products.'],
    [null, null],
    ['', null],
    [' \n\t ', null],
  ])('projects only public track copy (%j)', async (marketingDescription, expected) => {
    mocks.eventFindUnique.mockResolvedValue({
      name: 'Test Event',
      scheduleStatus: 'PUBLISHED',
      timezone: 'America/New_York',
      tracks: [{
        id: 'builders', name: 'Builders', color: '#0055ff',
        marketingDescription,
        description: 'Private organizer notes must never be a fallback',
      }],
      sessions: [],
    });

    const result = (await SchedulePage({ params })) as ReactElement<{ tracks: unknown[] }>;
    expect(result.props.tracks).toEqual([{
      id: 'builders', name: 'Builders', color: '#0055ff', marketingDescription: expected,
    }]);
    expect(mocks.eventFindUnique.mock.calls[0][0].include.tracks.select).toEqual({
      id: true, name: true, color: true, marketingDescription: true,
    });
  });
});
