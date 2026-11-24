/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectQueryReturnsEventStatus } from '../helpers/expect-event-query-returns-status';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/db', () => ({
  prisma: { event: { findUnique: mocks.eventFindUnique } },
}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));

import { ScheduleComingSoon } from '@/components/schedule-coming-soon';
import TracksIndexPage from '../../src/app/(public)/events/[eventSlug]/tracks/page';

describe('public tracks index coming-soon state', () => {
  beforeEach(() => vi.clearAllMocks());

  it("passes the event's lifecycle status to ScheduleComingSoon", async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt',
      name: 'Neutral Conf',
      slug: 'neutral-conf',
      status: 'DRAFT',
      scheduleStatus: 'DRAFT',
      tracks: [],
    });

    const result = (await TracksIndexPage({
      params: Promise.resolve({ eventSlug: 'neutral-conf' }),
    })) as ReactElement<{ eventName: string; eventSlug: string; status: string }>;

    expect(result.type).toBe(ScheduleComingSoon);
    expect(result.props).toEqual({
      eventName: 'Neutral Conf',
      eventSlug: 'neutral-conf',
      status: 'DRAFT',
    });
    expectQueryReturnsEventStatus(mocks.eventFindUnique.mock.calls[0]?.[0]);
  });
});
