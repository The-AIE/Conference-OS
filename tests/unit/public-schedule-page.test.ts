/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
      scheduleStatus: 'DRAFT',
      timezone: 'America/New_York',
      tracks: [{ id: 'secret-track', name: 'Secret', color: null }],
      sessions: [{ id: 'secret-session', title: 'Not public yet' }],
    });

    const result = (await SchedulePage({ params })) as ReactElement<{
      eventName: string;
      eventSlug: string;
    }>;

    expect(result.type).toBe(ScheduleComingSoon);
    expect(result.props).toEqual({ eventName: 'Test Event', eventSlug: 'test-event' });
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
});
